import { formatBashResult } from "../tools/bash/background.ts";
import { capturePair, pump } from "../tools/bash/capture.ts";
import { shellCommand } from "../tools/bash/shell.ts";

const DEFAULT_TIMEOUT_MS = 120_000;

// Runs a one-off shell command for the `!` input prefix and returns the same
// formatted `<bash …>` block the model sees from the Bash tool. Never throws:
// spawn failures, aborts, and timeouts all render as a result block so the
// caller can display it and feed it to the model unconditionally.
export const runBangCommand = async (
    command: string,
    cwd: string,
    signal: AbortSignal,
    outputDir: string | null,
    timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<string> => {
    const startedAt = performance.now();
    try {
        const proc = Bun.spawn({
            cmd: await shellCommand(command),
            cwd,
            stdout: "pipe",
            stderr: "pipe",
            ...(process.platform !== "win32" ? { detached: true } : {}),
        });
        const killTimer = setTimeout(() => proc.kill(), timeoutMs);
        const onAbort = (): void => proc.kill();
        signal.addEventListener("abort", onAbort, { once: true });
        try {
            const captures = capturePair(outputDir, "bang");
            await Promise.all([
                pump(proc.stdout, captures.stdout),
                pump(proc.stderr, captures.stderr),
            ]);
            const exitCode = await proc.exited;
            const durationMs = Math.round(performance.now() - startedAt);
            return formatBashResult(
                captures.stdout.render(),
                captures.stderr.render(),
                exitCode,
                durationMs,
            );
        } finally {
            clearTimeout(killTimer);
            signal.removeEventListener("abort", onAbort);
        }
    } catch (e) {
        const durationMs = Math.round(performance.now() - startedAt);
        return formatBashResult("", e instanceof Error ? e.message : String(e), 1, durationMs);
    }
};
