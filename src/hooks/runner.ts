import type { HookEntry, HookEventPayload, HookResult } from "./types.ts";

const DEFAULT_TIMEOUT_SEC = 60;
const OUTPUT_CAP = 32_000;

const truncate = (text: string): string =>
    text.length > OUTPUT_CAP
        ? `${text.slice(0, OUTPUT_CAP)}\n…(truncated, ${text.length - OUTPUT_CAP} more chars)`
        : text;

// A hook that never gave an answer. With the default policy that is "continue",
// which is how a PreToolUse safety hook used to fail open on a timeout; with
// onFailure "block" the action is refused, and the message says the hook
// failed, so nobody reads it as the hook having decided.
const failed = (entry: HookEntry, why: string, stdout = "", stderr = ""): HookResult => {
    const message = `hook failed (${why}): ${entry.command}`;
    if (entry.onFailure === "block") {
        const detail = stderr.trim().length > 0 ? `\n${stderr.trim()}` : "";
        return {
            action: "block",
            stdout,
            stderr: `${message} — blocked because this hook's onFailure is "block", not because the hook decided to block.${detail}`,
        };
    }
    return { action: "continue", stdout, stderr: stderr.length > 0 ? stderr : message };
};

const runSingle = async (
    entry: HookEntry,
    payload: HookEventPayload,
    signal: AbortSignal,
): Promise<HookResult> => {
    const timeoutSec = entry.timeout ?? DEFAULT_TIMEOUT_SEC;
    const timeoutMs = timeoutSec * 1000;

    let proc;
    try {
        proc = Bun.spawn({
            cmd: ["sh", "-c", entry.command],
            stdout: "pipe",
            stderr: "pipe",
            stdin: "pipe",
            env: {
                ...process.env,
                YE_EVENT: payload.event,
                ...(payload.tool_name ? { YE_TOOL_NAME: payload.tool_name } : {}),
                ...(payload.file_paths ? { YE_FILE_PATHS: payload.file_paths.join(" ") } : {}),
                ...(payload.model ? { YE_MODEL: payload.model } : {}),
                YE_PROJECT_DIR: payload.project_dir,
            },
        });
    } catch (e) {
        return failed(entry, `could not start: ${e instanceof Error ? e.message : String(e)}`);
    }

    const stdinPayload = JSON.stringify(payload);
    proc.stdin.write(stdinPayload);
    proc.stdin.end();

    let timedOut = false;
    let aborted = false;

    const timer = setTimeout(() => {
        timedOut = true;
        try {
            proc.kill(9);
        } catch {
            /* already dead */
        }
    }, timeoutMs);

    const onAbort = (): void => {
        aborted = true;
        try {
            proc.kill(9);
        } catch {
            /* already dead */
        }
    };
    if (signal.aborted) {
        onAbort();
    } else {
        signal.addEventListener("abort", onAbort, { once: true });
    }

    const [stdoutRaw, stderrRaw] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
    ]);

    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);

    if (aborted) {
        return entry.onFailure === "block"
            ? failed(entry, "aborted")
            : { action: "continue", stdout: "", stderr: "" };
    }

    if (timedOut) {
        return failed(entry, `timed out after ${timeoutSec}s`);
    }

    const exitCode = await proc.exited;
    const stdout = truncate(stdoutRaw);
    const stderr = truncate(stderrRaw);

    if (exitCode === 2) return { action: "block", stdout, stderr };
    if (exitCode !== 0 && entry.onFailure === "block") {
        return failed(entry, `exit code ${exitCode}`, stdout, stderr);
    }
    return { action: "continue", stdout, stderr };
};

export const runHooks = async (
    entries: readonly HookEntry[] | undefined,
    payload: HookEventPayload,
    signal: AbortSignal,
): Promise<HookResult | null> => {
    if (!entries || entries.length === 0) return null;

    let combinedStdout = "";
    let combinedStderr = "";

    for (const entry of entries) {
        const result = await runSingle(entry, payload, signal);
        if (result.stdout.length > 0)
            combinedStdout += (combinedStdout ? "\n" : "") + result.stdout;
        if (result.stderr.length > 0)
            combinedStderr += (combinedStderr ? "\n" : "") + result.stderr;
        if (result.action === "block") {
            return { action: "block", stdout: combinedStdout, stderr: combinedStderr };
        }
    }

    return { action: "continue", stdout: combinedStdout, stderr: combinedStderr };
};
