import { resolveAgent, type ResolvedAgent } from "./catalogue.ts";
import { subagentBudgetFor, type SpawnContext } from "./index.ts";
import { runInProcess } from "./isolate/inProcess.ts";
import { SubagentMailbox, type MailboxSender } from "./mailbox.ts";
import type { SubagentKind, SubagentResult, SubagentSpec } from "./types.ts";
import { newChatItemId } from "../components/chatItems.ts";
import { retryLimits } from "../components/notices.ts";
import {
    formatElapsed,
    TranscriptBuilder,
    TranscriptStore,
} from "../components/transcriptBuilder.ts";
import type { Event } from "../pipeline/events.ts";
import { resumeNote } from "../pipeline/steerNote.ts";
import type { Message } from "../providers/index.ts";
import { replaySessionFile } from "../storage/index.ts";

// Fired on anything the agent list shows: a task starting, settling, being
// delivered or resumed, a steer queued or delivered. Module-level so the UI
// subscribes once and follows session rotation without re-subscribing.
const changeListeners = new Set<() => void>();

export const onSubagentsChanged = (listener: () => void): (() => void) => {
    changeListeners.add(listener);
    return () => {
        changeListeners.delete(listener);
    };
};

const notifyChanged = (): void => {
    for (const listener of changeListeners) listener();
};

interface RunInput {
    readonly prompt: string;
    readonly maxTurns: number;
    readonly seedHistory?: readonly Message[];
    // Resume: rebuild history from this sidechain and keep appending to it.
    readonly replayPath?: string;
}

export type MessageResult =
    | {
          readonly ok: true;
          readonly kind: "queued" | "resumed";
          readonly task: BackgroundSubagentTask;
      }
    | { readonly ok: false; readonly error: string };

// Backstop watchdog: if a running subagent emits no events for this long it is
// presumed dead and force-failed, so it can never stay "running" forever (which
// would leave the parent waiting on a ghost). The threshold sits above the
// longest legitimate silence — a single foreground tool call (Bash caps at
// 900s) — so active work is never false-killed. The provider-stream stall
// timeout in dispatch.ts is the fast, precise path; this only catches the rare
// non-stream hang.
const SUBAGENT_STALL_TIMEOUT_MS = 20 * 60 * 1000;
const SUBAGENT_SWEEP_INTERVAL_MS = 30 * 1000;

export interface BackgroundSubagentTask {
    readonly id: string;
    readonly kind: SubagentKind;
    readonly prompt: string;
    status: "running" | "completed" | "failed" | "killed";
    summary: string;
    transcriptPath: string;
    turnCount: number;
    error: string;
    delivered: boolean;
    readonly startedAt: number;
    // Start of the current run; a resume starts a new one.
    runStartedAt: number;
    // When the current run settled; null while it runs.
    endedAt: number | null;
    // Updated on every child event; the watchdog fails a task whose activity
    // has gone silent past SUBAGENT_STALL_TIMEOUT_MS.
    lastActivityAt: number;
    abortController: AbortController | null;
    // Built from the child's events by the same builder the main chat uses, so
    // opening an agent shows its whole run, drawn exactly like the main chat.
    readonly transcript: TranscriptStore;
    // Steering inbox. Closed the moment the task leaves "running", so a message
    // typed at an agent that already finished is refused rather than sitting in
    // a queue nothing will ever read; a resume reopens it.
    readonly mailbox: SubagentMailbox;
    // Kept so a resume runs the same agent: prompt, tools, model, turn ceiling.
    readonly resolved: ResolvedAgent;
    // Stopped from the agent list rather than by the parent's KillAgent.
    stoppedByUser: boolean;
}

type TerminalStatus = "completed" | "failed" | "killed";

const CLOSE_REASON: Readonly<Record<TerminalStatus, string>> = {
    completed: "the subagent already finished",
    failed: "the subagent failed",
    killed: "the subagent was stopped",
};

class BackgroundSubagentManager {
    private readonly tasks = new Map<string, BackgroundSubagentTask>();
    private readonly builders = new Map<string, TranscriptBuilder>();
    // What the user did to an agent from its own view, for the parent's next
    // turn: without it the parent still thinks a resumed agent is finished.
    private userNotes: string[] = [];
    private counter = 0;
    private sweepTimer: ReturnType<typeof setInterval> | null = null;

    start(spec: SubagentSpec, ctx: SpawnContext): string {
        const id = `subagent-${++this.counter}`;
        const resolved = resolveAgent(spec, ctx.parentProjectRoot, subagentBudgetFor(ctx.config));

        const transcript = new TranscriptStore();
        const builder = new TranscriptBuilder(transcript, retryLimits(ctx.config));
        this.builders.set(id, builder);
        const mailbox = new SubagentMailbox({
            onDelivered: (message) => {
                builder.finish();
                builder.append(userItem(message.text));
                if (message.from === "user") {
                    this.userNotes.push(
                        `The user sent ${id} this directly: «${quote(message.text)}». Don't repeat it or message the agent about it unless the user asks.`,
                    );
                }
                notifyChanged();
            },
        });
        builder.append(userItem(spec.prompt));

        const task: BackgroundSubagentTask = {
            id,
            kind: spec.kind,
            prompt: spec.prompt,
            status: "running",
            summary: "",
            transcriptPath: "",
            turnCount: 0,
            error: "",
            delivered: false,
            startedAt: Date.now(),
            runStartedAt: Date.now(),
            endedAt: null,
            lastActivityAt: Date.now(),
            abortController: null,
            transcript,
            mailbox,
            resolved,
            stoppedByUser: false,
        };
        this.tasks.set(id, task);
        this.ensureSweep();
        this.run(task, ctx, {
            prompt: resolved.userPrompt,
            seedHistory: resolved.seedHistory,
            maxTurns: resolved.maxTurns,
        });
        notifyChanged();
        return id;
    }

    private run(task: BackgroundSubagentTask, ctx: SpawnContext, run: RunInput): void {
        const { resolved, transcript } = task;
        const builder = this.builders.get(task.id)!;
        const abort = new AbortController();
        task.abortController = abort;
        task.runStartedAt = Date.now();

        const onChildEvent = (evt: Event): void => {
            // A stopped run unwinds for a while after the kill; its last events
            // would land below the "(stopped)" line.
            if (task.status !== "running") return;
            task.lastActivityAt = Date.now();
            // Nobody can answer a subagent's prompt (inProcess denies it), so
            // its row must not read as one the user was asked about.
            if (evt.type !== "permission.prompt") builder.handle(evt);
            if (evt.type === "turn.start") transcript.setStreaming(true);
            if (evt.type === "turn.end") transcript.setStreaming(false);
        };

        const execute = async (): Promise<SubagentResult> => {
            const seedHistory =
                run.replayPath !== undefined
                    ? (await replaySessionFile(run.replayPath)).history
                    : run.seedHistory;
            return runInProcess({
                parentProjectId: ctx.parentProjectId,
                parentProjectRoot: ctx.parentProjectRoot,
                parentSessionId: ctx.parentSessionId,
                contextWindow: ctx.contextWindow,
                prompt: run.prompt,
                systemPrompt: resolved.systemPrompt,
                allowedTools: resolved.allowedTools,
                maxTurns: run.maxTurns,
                seedHistory,
                config: ctx.config,
                provider: ctx.provider,
                signal: abort.signal,
                ...(resolved.model !== undefined ? { model: resolved.model } : {}),
                ...(resolved.effort !== undefined ? { effort: resolved.effort } : {}),
                includeNotes: resolved.includeNotes,
                ...(run.replayPath !== undefined ? { resumePath: run.replayPath } : {}),
                onChildEvent,
                mailbox: task.mailbox,
            });
        };

        // A kill or the stall sweep settles the task before the run unwinds; the
        // run ending afterwards must not overwrite that with "completed", or a
        // stopped agent would read as resumable.
        void execute()
            .then((result: SubagentResult) => {
                if (task.status !== "running") return;
                task.summary = result.summary;
                task.transcriptPath = result.transcriptPath;
                task.turnCount += result.turnCount;
                this.settle(task, "completed");
            })
            .catch((err: unknown) => {
                if (task.status !== "running") return;
                task.error = err instanceof Error ? err.message : String(err);
                this.settle(task, "failed");
            });
    }

    // An id, or an agent kind that names exactly one task. Claude Code addresses
    // agents by name; ours have only a kind, which is a name only while unique.
    find(ref: string): BackgroundSubagentTask | string {
        const byId = this.tasks.get(ref);
        if (byId) return byId;
        const key = ref.trim().toLowerCase();
        const byKind = [...this.tasks.values()].filter((t) => t.kind.toLowerCase() === key);
        if (byKind.length === 1) return byKind[0]!;
        if (byKind.length > 1) {
            return `"${ref}" names ${byKind.length} subagents (${byKind
                .map((t) => `${t.id} ${t.status}`)
                .join(", ")}); address one by id.`;
        }
        const known = [...this.tasks.values()].map((t) => `${t.id} (${t.kind}, ${t.status})`);
        return (
            `no background subagent with id or name "${ref}" in this session. ` +
            (known.length > 0 ? `Known: ${known.join(", ")}.` : "No subagents have run.")
        );
    }

    // The one path for a message to an agent, from SendMessage or from the
    // transcript composer. A running agent reads it at the top of its next turn;
    // a completed one is resumed from its sidechain under the same id, so its new
    // result drains like any other.
    message(
        ref: string,
        text: string,
        ctx: SpawnContext,
        from: MailboxSender = "parent",
    ): MessageResult {
        const found = this.find(ref);
        if (typeof found === "string") return { ok: false, error: found };
        const task = found;
        if (text.trim().length === 0) return { ok: false, error: "message is empty" };
        switch (task.status) {
            case "running": {
                const queued = task.mailbox.enqueue(text, from);
                if (!queued.ok) return queued;
                notifyChanged();
                return { ok: true, kind: "queued", task };
            }
            case "failed":
                return {
                    ok: false,
                    error: `${task.id} failed and cannot be resumed (${task.error || "no details"}). Start a fresh subagent.`,
                };
            case "killed":
                return {
                    ok: false,
                    error: `${task.id} was stopped and cannot be resumed. Start a fresh subagent.`,
                };
            case "completed": {
                const resumed = this.resume(task, text.trim(), ctx, from);
                if (resumed.ok && from === "user") {
                    this.userNotes.push(
                        `The user resumed ${task.id} themselves with: «${quote(text.trim())}». It is running again; its result will reach you when it finishes. Don't message, resume or stop it unless the user asks.`,
                    );
                }
                return resumed;
            }
        }
    }

    drainUserNotes(): string[] {
        const notes = this.userNotes;
        this.userNotes = [];
        return notes;
    }

    unqueue(ref: string): string | null {
        const found = this.find(ref);
        if (typeof found === "string") return null;
        const text = found.mailbox.unqueue();
        if (text !== null) notifyChanged();
        return text;
    }

    private resume(
        task: BackgroundSubagentTask,
        text: string,
        ctx: SpawnContext,
        from: MailboxSender,
    ): MessageResult {
        // Resuming wipes `summary`; before the parent has drained it, that
        // would silently lose the first run's result.
        if (!task.delivered) {
            return {
                ok: false,
                error: `${task.id} finished but its result has not been delivered yet; it arrives at the start of the next turn. Send the message after reading it.`,
            };
        }
        if (task.transcriptPath.length === 0) {
            return { ok: false, error: `${task.id} has no transcript to resume from.` };
        }
        task.status = "running";
        task.endedAt = null;
        task.delivered = false;
        task.summary = "";
        task.error = "";
        task.lastActivityAt = Date.now();
        task.mailbox.reopen();
        this.builders.get(task.id)?.append(userItem(text));
        this.ensureSweep();
        this.run(task, ctx, {
            prompt: `${text}${resumeNote(from)}`,
            replayPath: task.transcriptPath,
            maxTurns: task.resolved.maxTurns,
        });
        notifyChanged();
        return { ok: true, kind: "resumed", task };
    }

    // Single exit for every terminal transition. The mailbox has to close on all
    // of them, and a status assignment scattered across five call sites is how
    // one of them would eventually be missed.
    private settle(task: BackgroundSubagentTask, status: TerminalStatus): void {
        task.status = status;
        task.endedAt = Date.now();
        task.mailbox.close(CLOSE_REASON[status]);
        const builder = this.builders.get(task.id);
        if (builder) {
            builder.finish();
            builder.stopOpenCalls();
            builder.addSystem(endLine(task, status));
        }
        task.transcript.setStreaming(false);
        notifyChanged();
    }

    poll(id: string): BackgroundSubagentTask | undefined {
        return this.tasks.get(id);
    }

    kill(id: string, by: MailboxSender = "parent"): boolean {
        const task = this.tasks.get(id);
        if (!task || task.status !== "running") return false;
        task.stoppedByUser = by === "user";
        this.settle(task, "killed");
        task.abortController?.abort();
        return true;
    }

    drainCompleted(): BackgroundSubagentTask[] {
        const completed: BackgroundSubagentTask[] = [];
        for (const task of this.tasks.values()) {
            if (!task.delivered && task.status !== "running") {
                completed.push(task);
                task.delivered = true;
            }
        }
        if (completed.length > 0) notifyChanged();
        return completed;
    }

    hasRunning(): boolean {
        for (const task of this.tasks.values()) {
            if (task.status === "running") return true;
        }
        return false;
    }

    // Non-mutating counterpart to drainCompleted, so a waiter can detect a
    // finished subagent without consuming it.
    hasUndelivered(): boolean {
        for (const task of this.tasks.values()) {
            if (!task.delivered && task.status !== "running") return true;
        }
        return false;
    }

    allTasks(): IterableIterator<BackgroundSubagentTask> {
        return this.tasks.values();
    }

    runningCount(): number {
        let count = 0;
        for (const task of this.tasks.values()) {
            if (task.status === "running") count += 1;
        }
        return count;
    }

    // Lazily arm the watchdog when the first task starts. It self-clears once no
    // task is running, so it never lingers.
    private ensureSweep(): void {
        if (this.sweepTimer !== null) return;
        this.sweepTimer = setInterval(() => this.sweepStalled(), SUBAGENT_SWEEP_INTERVAL_MS);
        this.sweepTimer.unref?.();
    }

    private sweepStalled(): void {
        const now = Date.now();
        for (const task of this.tasks.values()) {
            if (
                task.status === "running" &&
                now - task.lastActivityAt > SUBAGENT_STALL_TIMEOUT_MS
            ) {
                task.error = `subagent produced no activity for ${Math.round(
                    SUBAGENT_STALL_TIMEOUT_MS / 60000,
                )} minutes and is presumed dead`;
                this.settle(task, "failed");
                task.abortController?.abort();
            }
        }
        if (this.sweepTimer !== null && !this.hasRunning()) {
            clearInterval(this.sweepTimer);
            this.sweepTimer = null;
        }
    }

    // Returns a promise that resolves with the completed task when any running
    // task finishes. Polls every 500ms. Rejects if the signal is aborted.
    waitForCompletion(signal: AbortSignal): Promise<BackgroundSubagentTask> {
        return new Promise<BackgroundSubagentTask>((resolve, reject) => {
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
        if (this.sweepTimer !== null) {
            clearInterval(this.sweepTimer);
            this.sweepTimer = null;
        }
        for (const task of this.tasks.values()) {
            if (task.status === "running") {
                this.settle(task, "killed");
                task.abortController?.abort();
            }
        }
        this.tasks.clear();
        this.builders.clear();
        this.userNotes = [];
        notifyChanged();
    }
}

const QUOTE_MAX = 1000;
const quote = (text: string): string =>
    text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX)}…` : text;

const userItem = (content: string) =>
    ({ kind: "message", id: newChatItemId(), role: "user", content, mode: "AUTO" }) as const;

const endLine = (task: BackgroundSubagentTask, status: TerminalStatus): string => {
    switch (status) {
        case "completed":
            return `Worked for ${formatElapsed(Math.round((Date.now() - task.runStartedAt) / 1000))}`;
        case "failed":
            return `error: ${task.error || "the subagent failed"}`;
        case "killed":
            return "(stopped)";
    }
};

const managers = new Map<string, BackgroundSubagentManager>();

export const getBackgroundSubagentManager = (sessionId: string): BackgroundSubagentManager => {
    let mgr = managers.get(sessionId);
    if (!mgr) {
        mgr = new BackgroundSubagentManager();
        managers.set(sessionId, mgr);
    }
    return mgr;
};

export const destroyBackgroundSubagentManager = (sessionId: string): void => {
    const mgr = managers.get(sessionId);
    if (mgr) {
        mgr.cleanup();
        managers.delete(sessionId);
    }
};
