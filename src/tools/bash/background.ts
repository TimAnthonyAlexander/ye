import type { Subprocess } from "bun";
import { capturePair, pump } from "./capture.ts";
import { killGroupHard } from "./kill.ts";

export const formatBashResult = (
    stdout: string,
    stderr: string,
    exitCode: number,
    durationMs: number,
): string => {
    const body: string[] = [];
    if (stdout.length > 0) body.push(stdout);
    if (stderr.length > 0) body.push(`<stderr>\n${stderr}\n</stderr>`);
    // A closing </bash> tag (and an explicit note when there was no output)
    // makes the block unambiguously COMPLETE — a blocking command that printed
    // nothing must never read as still-running.
    if (body.length === 0) body.push("(command completed with no output)");
    return `<bash exit_code="${exitCode}" duration_ms="${durationMs}">\n${body.join("\n")}\n</bash>`;
};

// Completion notice for a terminal background task. A killed or timed-out task
// has no exit code, so it gets a plain partial-output body instead of a
// <bash exit_code="…"> block that would imply the command ran and failed.
export const formatBackgroundNotice = (task: BackgroundTask, durationMs: number): string => {
    const body =
        task.exitCode === null
            ? `${task.stdout}${task.stderr ? `\n<stderr>\n${task.stderr}\n</stderr>` : ""}`
            : formatBashResult(task.stdout, task.stderr, task.exitCode, durationMs);
    let headline: string;
    if (task.timedOut) {
        headline = `Background task ${task.id} was killed after hitting its timeout at ${durationMs}ms and did not complete — the output below is partial and there is no exit code.`;
    } else if (task.status === "killed") {
        headline = `Background task ${task.id} was killed after ${durationMs}ms before it completed — the output below is partial and there is no exit code.`;
    } else {
        headline = `Background task ${task.id} finished after ${durationMs}ms.`;
    }
    return `${headline}\nCommand: ${task.command}\n${body}`;
};

export interface BackgroundTask {
    readonly id: string;
    readonly command: string;
    readonly toolCallId: string;
    status: "running" | "completed" | "failed" | "killed";
    stdout: string;
    stderr: string;
    exitCode: number | null;
    // Distinguishes a timeout kill from a command that exited non-zero on its
    // own, so the completion notice can say which happened instead of inventing
    // an exit code.
    timedOut: boolean;
    delivered: boolean;
    readonly startedAt: number;
    // When it exited, timed out or was killed; null while it runs.
    endedAt: number | null;
}

// How long it ran, or has been running. Measured to delivery instead, a
// `sleep 8` read back as 11.7s: the notice is drained at the next turn's start.
export const ranForMs = (task: {
    readonly startedAt: number;
    readonly endedAt: number | null;
}): number => (task.endedAt ?? Date.now()) - task.startedAt;

class BackgroundTaskManager {
    private readonly tasks = new Map<string, BackgroundTask>();
    // Live process handles and timeout timers, kept out of BackgroundTask so the
    // task stays a plain data record. Both are needed to actually stop a task:
    // without the handle, kill() could only ever set a status flag.
    private readonly procs = new Map<string, Subprocess>();
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    private counter = 0;

    // `outputDir` is where an output too long to show whole is saved; null
    // saves nothing.
    start(
        command: string,
        cwd: string,
        timeoutMs: number,
        toolCallId: string,
        argv?: readonly string[],
        outputDir: string | null = null,
    ): string {
        const id = `bash-${++this.counter}`;
        const task: BackgroundTask = {
            id,
            command,
            toolCallId,
            status: "running",
            stdout: "",
            stderr: "",
            exitCode: null,
            timedOut: false,
            delivered: false,
            startedAt: Date.now(),
            endedAt: null,
        };
        this.tasks.set(id, task);

        const shellCmd =
            argv ??
            (process.platform === "win32"
                ? [process.env.ComSpec ?? "cmd.exe", "/d", "/s", "/c", command]
                : ["sh", "-c", command]);

        const proc: Subprocess = Bun.spawn({
            cmd: [...shellCmd],
            cwd,
            stdout: "pipe",
            stderr: "pipe",
            // New process group so `&`-backgrounded grandchildren die with the
            // shell when we signal -pid. POSIX only — on Windows `detached`
            // opens a separate console and detaches stdio, losing piped output.
            detached: process.platform !== "win32",
        });
        this.procs.set(id, proc);

        // Rendered onto the task as bytes arrive. Assigning once at exit would
        // leave task.stdout empty for the whole run, making a running task's
        // partial output unreadable.
        const captures = capturePair(outputDir, id);
        const markers = { stdout: "", stderr: "" };
        const render = (): void => {
            task.stdout = captures.stdout.render() + markers.stdout;
            task.stderr = captures.stderr.render() + markers.stderr;
        };

        void (async () => {
            await Promise.all([
                pump(proc.stdout as ReadableStream<Uint8Array>, captures.stdout, render),
                pump(proc.stderr as ReadableStream<Uint8Array>, captures.stderr, render),
            ]);

            const exitCode = await proc.exited;
            this.clearTimer(id);
            this.procs.delete(id);
            // A killed or timed-out task has already reached its terminal state.
            // The process exiting afterwards must not resurrect it as completed.
            if (task.status !== "running") return;
            task.exitCode = exitCode;
            task.status = exitCode === 0 ? "completed" : "failed";
            task.endedAt = Date.now();
        })();

        if (timeoutMs > 0) {
            const timer = setTimeout(() => {
                this.timers.delete(id);
                if (task.status !== "running") return;
                killGroupHard(proc);
                task.status = "failed";
                task.exitCode = null;
                task.timedOut = true;
                task.endedAt = Date.now();
                markers.stdout += "\n[background task timed out]";
                markers.stderr += `\ncommand timed out after ${timeoutMs}ms`;
                render();
            }, timeoutMs);
            timer.unref?.();
            this.timers.set(id, timer);
        }

        return id;
    }

    poll(id: string): BackgroundTask | undefined {
        return this.tasks.get(id);
    }

    allTasks(): IterableIterator<BackgroundTask> {
        return this.tasks.values();
    }

    kill(id: string): boolean {
        const task = this.tasks.get(id);
        if (!task || task.status !== "running") return false;
        task.status = "killed";
        task.exitCode = null;
        task.endedAt = Date.now();
        this.stopProcess(id);
        return true;
    }

    // Signal the real process group and drop the handle. Without this, "killed"
    // was a status flag only: the command kept running with the user's
    // privileges, kept appending output, and outlived the session.
    private stopProcess(id: string): void {
        this.clearTimer(id);
        const proc = this.procs.get(id);
        if (!proc) return;
        this.procs.delete(id);
        killGroupHard(proc);
    }

    private clearTimer(id: string): void {
        const timer = this.timers.get(id);
        if (timer === undefined) return;
        clearTimeout(timer);
        this.timers.delete(id);
    }

    drainCompleted(): BackgroundTask[] {
        const completed: BackgroundTask[] = [];
        for (const task of this.tasks.values()) {
            if (!task.delivered && task.status !== "running") {
                completed.push(task);
                task.delivered = true;
            }
        }
        return completed;
    }

    hasRunning(): boolean {
        for (const task of this.tasks.values()) {
            if (task.status === "running") return true;
        }
        return false;
    }

    // Non-mutating counterpart to drainCompleted, so a waiter can detect a
    // finished task without consuming it.
    hasUndelivered(): boolean {
        for (const task of this.tasks.values()) {
            if (!task.delivered && task.status !== "running") return true;
        }
        return false;
    }

    runningCount(): number {
        let count = 0;
        for (const task of this.tasks.values()) {
            if (task.status === "running") count += 1;
        }
        return count;
    }

    // Returns a promise that resolves with the completed task when any running
    // task finishes. Polls every 500ms. Rejects if the signal is aborted.
    waitForCompletion(signal: AbortSignal): Promise<BackgroundTask> {
        return new Promise<BackgroundTask>((resolve, reject) => {
            if (signal.aborted) {
                reject(new Error("aborted"));
                return;
            }
            const onAbort = (): void => {
                clearInterval(interval);
                reject(new Error("aborted"));
            };
            signal.addEventListener("abort", onAbort, { once: true });
            const interval = setInterval(() => {
                for (const task of this.tasks.values()) {
                    if (!task.delivered && task.status !== "running") {
                        clearInterval(interval);
                        signal.removeEventListener("abort", onAbort);
                        resolve(task);
                        return;
                    }
                }
            }, 500);
        });
    }

    cleanup(): void {
        for (const task of this.tasks.values()) {
            if (task.status === "running") {
                task.status = "killed";
                this.stopProcess(task.id);
            }
        }
        for (const id of [...this.timers.keys()]) this.clearTimer(id);
        this.tasks.clear();
        this.procs.clear();
    }
}

const managers = new Map<string, BackgroundTaskManager>();

// For lookups that must not create a manager no destroy path will clear.
export const peekBackgroundManager = (sessionId: string): BackgroundTaskManager | undefined =>
    managers.get(sessionId);

export const getBackgroundManager = (sessionId: string): BackgroundTaskManager => {
    let mgr = managers.get(sessionId);
    if (!mgr) {
        mgr = new BackgroundTaskManager();
        managers.set(sessionId, mgr);
    }
    return mgr;
};

export const destroyBackgroundManager = (sessionId: string): void => {
    const mgr = managers.get(sessionId);
    if (mgr) {
        mgr.cleanup();
        managers.delete(sessionId);
    }
};
