import { describe, expect, test } from "bun:test";
import { runHooks } from "./runner.ts";
import type { HookEntry, HookEventPayload } from "./types.ts";

const basicPayload: HookEventPayload = {
    event: "PreToolUse",
    tool_name: "Bash",
    tool_args: { command: "echo hello" },
    project_dir: "/tmp",
};

const signal = new AbortController().signal;

describe("runHooks", () => {
    test("returns null when hooks list is undefined", async () => {
        const result = await runHooks(undefined, basicPayload, signal);
        expect(result).toBeNull();
    });

    test("returns null when hooks list is empty", async () => {
        const result = await runHooks([], basicPayload, signal);
        expect(result).toBeNull();
    });

    test("runs exit-0 hook and captures stdout", async () => {
        const entries: readonly HookEntry[] = [{ type: "command", command: "echo 'hook ran ok'" }];
        const result = await runHooks(entries, basicPayload, signal);
        expect(result).not.toBeNull();
        expect(result!.action).toBe("continue");
        expect(result!.stdout).toContain("hook ran ok");
    });

    test("blocked by exit-2 hook", async () => {
        const entries: readonly HookEntry[] = [
            { type: "command", command: "echo blocked >&2; exit 2" },
        ];
        const result = await runHooks(entries, basicPayload, signal);
        expect(result).not.toBeNull();
        expect(result!.action).toBe("block");
        expect(result!.stderr).toContain("blocked");
    });

    test("non-zero non-blocking error (exit 1) does not block", async () => {
        const entries: readonly HookEntry[] = [
            { type: "command", command: "echo something failed >&2; exit 1" },
        ];
        const result = await runHooks(entries, basicPayload, signal);
        expect(result).not.toBeNull();
        expect(result!.action).toBe("continue");
        expect(result!.stderr).toContain("something failed");
    });

    test("timeout returns continue with timer message", async () => {
        const entries: readonly HookEntry[] = [
            { type: "command", command: "sleep 10", timeout: 1 },
        ];
        const result = await runHooks(entries, basicPayload, signal);
        expect(result).not.toBeNull();
        expect(result!.action).toBe("continue");
        expect(result!.stderr).toContain("timed out");
    });

    test("receives stdin JSON payload as env var", async () => {
        const entries: readonly HookEntry[] = [
            {
                type: "command",
                command:
                    "cat > /dev/null; echo $YE_EVENT && echo $YE_TOOL_NAME && echo $YE_PROJECT_DIR",
            },
        ];
        const result = await runHooks(entries, basicPayload, signal);
        expect(result).not.toBeNull();
        expect(result!.action).toBe("continue");
        expect(result!.stdout).toContain("PreToolUse");
        expect(result!.stdout).toContain("Bash");
        expect(result!.stdout).toContain("/tmp");
    });

    test("file paths env var when provided", async () => {
        const payload: HookEventPayload = {
            event: "PostToolUse",
            tool_name: "Write",
            file_paths: ["/tmp/a.ts", "/tmp/b.ts"],
            project_dir: "/tmp",
        };
        const entries: readonly HookEntry[] = [
            {
                type: "command",
                command: "echo $YE_FILE_PATHS",
            },
        ];
        const result = await runHooks(entries, payload, signal);
        expect(result).not.toBeNull();
        expect(result!.stdout).toContain("/tmp/a.ts");
        expect(result!.stdout).toContain("/tmp/b.ts");
    });

    test("aborted signal exits early with continue", async () => {
        const ctrl = new AbortController();
        const entries: readonly HookEntry[] = [
            { type: "command", command: "sleep 5", timeout: 60 },
        ];
        const promise = runHooks(entries, basicPayload, ctrl.signal);
        // Give the hook a moment to start, then abort.
        await new Promise((r) => setTimeout(r, 50));
        ctrl.abort();
        const result = await promise;
        expect(result).not.toBeNull();
        expect(result!.action).toBe("continue");
    });

    test("multiple hooks: first non-blocking runs, second blocks", async () => {
        const entries: readonly HookEntry[] = [
            { type: "command", command: "echo pass1" },
            { type: "command", command: "echo stopped >&2; exit 2" },
            { type: "command", command: "echo never-reached" },
        ];
        const result = await runHooks(entries, basicPayload, signal);
        expect(result).not.toBeNull();
        expect(result!.action).toBe("block");
        expect(result!.stderr).toContain("stopped");
    });
});

describe("onFailure", () => {
    const failing = (command: string, extra: Partial<HookEntry> = {}): readonly HookEntry[] => [
        { type: "command", command, onFailure: "block", ...extra },
    ];

    test("F1 a timeout blocks, and says the hook failed rather than decided", async () => {
        const result = await runHooks(failing("sleep 10", { timeout: 1 }), basicPayload, signal);
        expect(result!.action).toBe("block");
        expect(result!.stderr).toContain("hook failed (timed out after 1s)");
        expect(result!.stderr).toContain("not because the hook decided to block");
    });

    test("F2 an unexpected exit code blocks and keeps the hook's stderr", async () => {
        const result = await runHooks(failing("echo boom >&2; exit 3"), basicPayload, signal);
        expect(result!.action).toBe("block");
        expect(result!.stderr).toContain("exit code 3");
        expect(result!.stderr).toContain("boom");
    });

    test("F3 exit 0 still continues and exit 2 still blocks as a decision", async () => {
        expect((await runHooks(failing("exit 0"), basicPayload, signal))!.action).toBe("continue");
        const decided = await runHooks(failing("echo no >&2; exit 2"), basicPayload, signal);
        expect(decided!.action).toBe("block");
        expect(decided!.stderr).not.toContain("hook failed");
    });

    test("F4 an abort blocks under onFailure block", async () => {
        const ctrl = new AbortController();
        const promise = runHooks(failing("sleep 5"), basicPayload, ctrl.signal);
        await new Promise((r) => setTimeout(r, 50));
        ctrl.abort();
        const result = await promise;
        expect(result!.action).toBe("block");
        expect(result!.stderr).toContain("hook failed (aborted)");
    });

    test("F5 the default still fails open", async () => {
        const result = await runHooks(
            [{ type: "command", command: "exit 3" }],
            basicPayload,
            signal,
        );
        expect(result!.action).toBe("continue");
    });

    test("F6 YE_MODEL is set from the payload's model", async () => {
        const result = await runHooks(
            [{ type: "command", command: "cat > /dev/null; echo $YE_MODEL" }],
            { ...basicPayload, model: "claude-opus-4-8", context_window: 200_000 },
            signal,
        );
        expect(result!.stdout).toContain("claude-opus-4-8");
    });
});
