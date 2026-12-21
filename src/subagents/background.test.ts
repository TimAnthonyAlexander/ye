import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

// Mock runInProcess so it never resolves — tasks stay "running" until we
// explicitly kill them. This keeps tests deterministic and fast.
const runInputs: { prompt: string }[] = [];
mock.module("./isolate/inProcess.ts", () => ({
    runInProcess: async (input: { prompt: string }): Promise<never> => {
        runInputs.push(input);
        return new Promise(() => {});
    },
}));

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveToolAlias } from "../tools/toolAliases.ts";
import { destroyBackgroundSubagentManager, getBackgroundSubagentManager } from "./background.ts";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const uniqueSession = (() => {
    let n = 0;
    return () => `test-session-${++n}`;
})();

const makeCtx = () =>
    ({
        parentProjectId: "proj-1",
        parentProjectRoot: "/tmp/test",
        parentSessionId: uniqueSession(),
        contextWindow: 100_000,
        config: { maxTurns: { subagent: 25 } },
        provider: {},
        signal: new AbortController().signal,
    }) as any;

// ---------------------------------------------------------------------------
// BackgroundSubagentManager (accessed via factory)
// ---------------------------------------------------------------------------

describe("BackgroundSubagentManager", () => {
    let sessionId: string;
    let ctx: ReturnType<typeof makeCtx>;

    beforeEach(() => {
        sessionId = uniqueSession();
        ctx = makeCtx();
    });

    afterEach(() => {
        // Clean up the manager so tests don't leak state.
        destroyBackgroundSubagentManager(sessionId);
    });

    // -- start ---------------------------------------------------------------

    describe("start", () => {
        test("returns an id starting with 'subagent-'", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "hello" }, ctx);
            expect(id.startsWith("subagent-")).toBe(true);
        });

        test("registers the task with status 'running'", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "hello" }, ctx);
            const task = mgr.poll(id);
            expect(task).not.toBeUndefined();
            expect(task!.status).toBe("running");
        });

        test("two starts produce sequential ids", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id1 = mgr.start({ kind: "general", prompt: "first" }, ctx);
            const id2 = mgr.start({ kind: "general", prompt: "second" }, ctx);
            expect(id1).toBe("subagent-1");
            expect(id2).toBe("subagent-2");
        });

        test("task carries the kind and prompt, and its transcript opens with the prompt", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "verification", prompt: "verify this" }, ctx);
            const task = mgr.poll(id)!;
            expect(task.kind).toBe("verification");
            expect(task.prompt).toBe("verify this");
            expect(task.transcript.get().items).toEqual([
                expect.objectContaining({ kind: "message", role: "user", content: "verify this" }),
            ]);
        });

        test("task has a non-null abortController", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "explore", prompt: "find stuff" }, ctx);
            const task = mgr.poll(id)!;
            expect(task.abortController).not.toBeNull();
        });

        test("task has delivered=false and startedAt is a recent timestamp", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const before = Date.now();
            const id = mgr.start({ kind: "general", prompt: "ts" }, ctx);
            const after = Date.now();
            const task = mgr.poll(id)!;
            expect(task.delivered).toBe(false);
            expect(task.startedAt).toBeGreaterThanOrEqual(before);
            expect(task.startedAt).toBeLessThanOrEqual(after);
        });
    });

    // -- poll ----------------------------------------------------------------

    describe("poll", () => {
        test("returns undefined for an unknown id", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            expect(mgr.poll("nonexistent")).toBeUndefined();
        });

        test("returns the task for a known id", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "poll-me" }, ctx);
            const task = mgr.poll(id);
            expect(task).not.toBeUndefined();
            expect(task!.id).toBe(id);
        });
    });

    // -- kill ----------------------------------------------------------------

    describe("kill", () => {
        test("returns false for an unknown id", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            expect(mgr.kill("nonexistent")).toBe(false);
        });

        test("returns false for an already-killed task", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "kill-me" }, ctx);
            expect(mgr.kill(id)).toBe(true);
            expect(mgr.kill(id)).toBe(false); // already "killed"
        });

        test("returns false for an already-completed task", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "complete-me" }, ctx);
            // Simulate completion by mutating status directly
            mgr.poll(id)!.status = "completed";
            expect(mgr.kill(id)).toBe(false);
        });

        test("returns true for a running task, sets status to 'killed'", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "kill-running" }, ctx);
            expect(mgr.kill(id)).toBe(true);
            expect(mgr.poll(id)!.status).toBe("killed");
        });

        test("calls abort on the task's AbortController", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "abort-me" }, ctx);
            const task = mgr.poll(id)!;
            expect(task.abortController!.signal.aborted).toBe(false);
            mgr.kill(id);
            expect(task.abortController!.signal.aborted).toBe(true);
        });
    });

    // -- drainCompleted ------------------------------------------------------

    describe("drainCompleted", () => {
        test("returns empty array when no tasks exist", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            expect(mgr.drainCompleted()).toEqual([]);
        });

        test("returns empty array when only running tasks exist", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            mgr.start({ kind: "general", prompt: "run" }, ctx);
            expect(mgr.drainCompleted()).toEqual([]);
        });

        test("returns killed tasks (status !== 'running', delivered === false)", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "drain-killed" }, ctx);
            mgr.kill(id);
            const drained = mgr.drainCompleted();
            expect(drained.length).toBe(1);
            expect(drained[0]!.id).toBe(id);
            expect(drained[0]!.status).toBe("killed");
        });

        test("marks tasks as delivered after draining", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "drain-deliver" }, ctx);
            mgr.kill(id);
            mgr.drainCompleted();
            expect(mgr.poll(id)!.delivered).toBe(true);
        });

        test("second drain returns empty (tasks already delivered)", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "drain-twice" }, ctx);
            mgr.kill(id);
            expect(mgr.drainCompleted().length).toBe(1);
            expect(mgr.drainCompleted()).toEqual([]);
        });

        test("returns completed tasks (manually set status)", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "complete-me" }, ctx);
            mgr.poll(id)!.status = "completed";
            const drained = mgr.drainCompleted();
            expect(drained.length).toBe(1);
            expect(drained[0]!.status).toBe("completed");
        });

        test("returns failed tasks (manually set status)", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "fail-me" }, ctx);
            mgr.poll(id)!.status = "failed";
            const drained = mgr.drainCompleted();
            expect(drained.length).toBe(1);
            expect(drained[0]!.status).toBe("failed");
        });

        test("mixes completed, failed, and killed tasks but skips running", () => {
            const mgr = getBackgroundSubagentManager(sessionId);

            const running = mgr.start({ kind: "general", prompt: "keep-running" }, ctx);
            const killed = mgr.start({ kind: "general", prompt: "kill-me" }, ctx);
            const completed = mgr.start({ kind: "general", prompt: "complete-me" }, ctx);
            const failed = mgr.start({ kind: "general", prompt: "fail-me" }, ctx);

            mgr.kill(killed);
            mgr.poll(completed)!.status = "completed";
            mgr.poll(failed)!.status = "failed";

            const drained = mgr.drainCompleted();
            const ids = drained.map((t) => t.id);
            expect(ids).toContain(killed);
            expect(ids).toContain(completed);
            expect(ids).toContain(failed);
            expect(ids).not.toContain(running);
            expect(drained.length).toBe(3);
        });
    });

    // -- hasRunning ----------------------------------------------------------

    describe("hasRunning", () => {
        test("returns false when no tasks exist", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            expect(mgr.hasRunning()).toBe(false);
        });

        test("returns false when all tasks are completed", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "done" }, ctx);
            mgr.poll(id)!.status = "completed";
            expect(mgr.hasRunning()).toBe(false);
        });

        test("returns true when at least one task is running", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            mgr.start({ kind: "general", prompt: "run" }, ctx);
            expect(mgr.hasRunning()).toBe(true);
        });

        test("returns false when the only running task is killed", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "kill-me" }, ctx);
            mgr.kill(id);
            expect(mgr.hasRunning()).toBe(false);
        });

        test("returns true when one task is killed but another is running", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const killedId = mgr.start({ kind: "general", prompt: "kill-me" }, ctx);
            mgr.start({ kind: "general", prompt: "still-running" }, ctx);
            mgr.kill(killedId);
            expect(mgr.hasRunning()).toBe(true);
        });
    });

    // -- runningCount --------------------------------------------------------

    describe("runningCount", () => {
        test("returns 0 when no tasks exist", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            expect(mgr.runningCount()).toBe(0);
        });

        test("returns the count of running tasks only", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            mgr.start({ kind: "general", prompt: "a" }, ctx);
            mgr.start({ kind: "general", prompt: "b" }, ctx);
            mgr.start({ kind: "general", prompt: "c" }, ctx);
            expect(mgr.runningCount()).toBe(3);
        });

        test("excludes killed tasks from the count", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            mgr.start({ kind: "general", prompt: "a" }, ctx);
            const b = mgr.start({ kind: "general", prompt: "b" }, ctx);
            mgr.kill(b);
            expect(mgr.runningCount()).toBe(1);
        });

        test("excludes completed and failed tasks", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const running = mgr.start({ kind: "general", prompt: "run" }, ctx);
            const completed = mgr.start({ kind: "general", prompt: "done" }, ctx);
            const failed = mgr.start({ kind: "general", prompt: "fail" }, ctx);
            mgr.poll(completed)!.status = "completed";
            mgr.poll(failed)!.status = "failed";
            expect(mgr.runningCount()).toBe(1);
            expect(mgr.poll(running)!.status).toBe("running");
        });
    });

    // -- allTasks ------------------------------------------------------------

    describe("allTasks", () => {
        test("returns empty iterator when no tasks exist", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            expect([...mgr.allTasks()]).toEqual([]);
        });

        test("returns all registered tasks regardless of status", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const running = mgr.start({ kind: "general", prompt: "run" }, ctx);
            const killed = mgr.start({ kind: "general", prompt: "kill" }, ctx);
            const completed = mgr.start({ kind: "general", prompt: "done" }, ctx);
            mgr.kill(killed);
            mgr.poll(completed)!.status = "completed";

            const all = [...mgr.allTasks()];
            const ids = all.map((t) => t.id);
            expect(ids).toContain(running);
            expect(ids).toContain(killed);
            expect(ids).toContain(completed);
            expect(all.length).toBe(3);
        });
    });

    // -- cleanup -------------------------------------------------------------

    describe("cleanup", () => {
        test("kills all running tasks and clears the task map", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "clean-me" }, ctx);
            expect(mgr.hasRunning()).toBe(true);

            mgr.cleanup();

            // After cleanup the map is cleared — task is gone.
            expect(mgr.poll(id)).toBeUndefined();
            expect(mgr.hasRunning()).toBe(false);
            expect(mgr.runningCount()).toBe(0);
        });

        test("leaves already-killed tasks as killed (idempotent)", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "already-dead" }, ctx);
            mgr.kill(id);
            expect(mgr.poll(id)!.status).toBe("killed");

            mgr.cleanup();
            // Map cleared, task gone
            expect(mgr.poll(id)).toBeUndefined();
        });
    });

    // -- waitForCompletion ---------------------------------------------------

    describe("waitForCompletion", () => {
        test("returns a promise", () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const promise = mgr.waitForCompletion(new AbortController().signal);
            expect(promise).toBeInstanceOf(Promise);
        });

        test("promise resolves when a non-running, undelivered task exists", async () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const id = mgr.start({ kind: "general", prompt: "resolve-me" }, ctx);

            // Kill the task so it becomes non-running. The poll loop (500 ms)
            // will pick it up since delivered is still false.
            const promise = mgr.waitForCompletion(new AbortController().signal);

            // Kill after a short delay to simulate async completion
            setTimeout(() => mgr.kill(id), 10);

            const resolved = await promise;
            expect(resolved.id).toBe(id);
            expect(resolved.status).toBe("killed");
        });

        test("promise rejects when the signal is already aborted", async () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            const controller = new AbortController();
            controller.abort();

            await expect(mgr.waitForCompletion(controller.signal)).rejects.toThrow("aborted");
        });

        test("promise rejects when the signal is aborted after waiting", async () => {
            const mgr = getBackgroundSubagentManager(sessionId);
            // Start a task that stays running (never-resolving mock).
            mgr.start({ kind: "general", prompt: "wait-forever" }, ctx);

            const controller = new AbortController();
            const promise = mgr.waitForCompletion(controller.signal);

            // Abort after 100ms
            setTimeout(() => controller.abort(), 100);

            await expect(promise).rejects.toThrow("aborted");
        });
    });
});

// ---------------------------------------------------------------------------
// getBackgroundSubagentManager (singleton factory)
// ---------------------------------------------------------------------------

describe("getBackgroundSubagentManager", () => {
    test("returns same instance for the same sessionId", () => {
        const sid = uniqueSession();
        const a = getBackgroundSubagentManager(sid);
        const b = getBackgroundSubagentManager(sid);
        expect(a).toBe(b);
    });

    test("returns different instances for different sessionIds", () => {
        const a = getBackgroundSubagentManager(uniqueSession());
        const b = getBackgroundSubagentManager(uniqueSession());
        expect(a).not.toBe(b);
    });
});

// ---------------------------------------------------------------------------
// destroyBackgroundSubagentManager
// ---------------------------------------------------------------------------

describe("destroyBackgroundSubagentManager", () => {
    test("cleans up the manager and removes it from the registry", () => {
        const sid = uniqueSession();
        const mgr = getBackgroundSubagentManager(sid);
        mgr.start({ kind: "general", prompt: "will-be-destroyed" }, {
            parentProjectId: "proj-1",
            parentProjectRoot: "/tmp/test",
            parentSessionId: sid,
            contextWindow: 100_000,
            config: { maxTurns: { subagent: 25 } },
            provider: {},
            signal: new AbortController().signal,
        } as any);
        expect(mgr.hasRunning()).toBe(true);

        destroyBackgroundSubagentManager(sid);

        // After destroy, a new call returns a different instance.
        const newMgr = getBackgroundSubagentManager(sid);
        expect(newMgr).not.toBe(mgr);
        expect(newMgr.hasRunning()).toBe(false);
    });

    test("is a no-op for an unknown sessionId (does not throw)", () => {
        expect(() => destroyBackgroundSubagentManager("never-registered")).not.toThrow();
    });
});

// ---------------------------------------------------------------------------
// message — SendMessage and the transcript composer share this path
// ---------------------------------------------------------------------------

describe("message", () => {
    let sid: string;
    let ctx: ReturnType<typeof makeCtx>;

    beforeEach(() => {
        sid = uniqueSession();
        ctx = makeCtx();
    });

    afterEach(() => {
        destroyBackgroundSubagentManager(sid);
    });

    test("M1 a running agent queues the message in its mailbox", () => {
        const mgr = getBackgroundSubagentManager(sid);
        const id = mgr.start({ kind: "general", prompt: "go" }, ctx);
        const result = mgr.message(id, "also check tests", ctx);
        expect(result).toMatchObject({ ok: true, kind: "queued" });
        expect(
            mgr
                .poll(id)!
                .mailbox.queued()
                .map((m) => m.text),
        ).toEqual(["also check tests"]);
    });

    test("M2 failed and killed agents are refused with the reason", () => {
        const mgr = getBackgroundSubagentManager(sid);
        const failed = mgr.start({ kind: "general", prompt: "a" }, ctx);
        mgr.poll(failed)!.status = "failed";
        mgr.poll(failed)!.error = "provider exploded";
        const failedResult = mgr.message(failed, "retry", ctx);
        expect(failedResult.ok).toBe(false);
        if (!failedResult.ok) expect(failedResult.error).toContain("provider exploded");

        const killed = mgr.start({ kind: "explore", prompt: "b" }, ctx);
        mgr.kill(killed);
        const killedResult = mgr.message(killed, "retry", ctx);
        expect(killedResult.ok).toBe(false);
        if (!killedResult.ok) expect(killedResult.error).toContain("was stopped");
    });

    test("M3 a completed agent resumes under the same id from its sidechain", async () => {
        const dir = await mkdtemp(join(tmpdir(), "ye-resume-"));
        const path = join(dir, "side.jsonl");
        await writeFile(
            path,
            [
                JSON.stringify({ type: "user.message", content: "find the bug" }),
                JSON.stringify({ type: "turn.start", turnIndex: 0 }),
                JSON.stringify({ type: "model.text", delta: "found it in a.ts" }),
                "",
            ].join("\n"),
        );
        const mgr = getBackgroundSubagentManager(sid);
        const id = mgr.start({ kind: "general", prompt: "find the bug" }, ctx);
        const task = mgr.poll(id)!;
        task.status = "completed";
        task.delivered = true;
        task.transcriptPath = path;
        task.turnCount = 3;
        task.mailbox.close("the subagent already finished");

        const result = mgr.message(id, "now fix it", ctx);
        expect(result).toMatchObject({ ok: true, kind: "resumed" });
        expect(task.status as string).toBe("running");
        expect(task.delivered).toBe(false);
        expect(task.mailbox.isClosed()).toBe(false);
        expect(task.transcript.get().items.at(-1)).toMatchObject({
            kind: "message",
            role: "user",
            content: "now fix it",
        });
        // The agent is told its earlier task still stands; the bubble shows the
        // message alone.
        const before = runInputs.length;
        for (let i = 0; i < 100 && runInputs.length === before; i++) await Bun.sleep(5);
        const prompt = runInputs.at(-1)!.prompt;
        expect(prompt.startsWith("now fix it\n\n<system-note")).toBe(true);
        expect(prompt).toContain("The message above from the parent agent resumes you");
        expect(prompt).toContain("Your earlier task still stands unless the message changes it");
        await rm(dir, { recursive: true, force: true });
    });

    test("M4 an agent that spent its whole turn budget is still resumed", () => {
        const mgr = getBackgroundSubagentManager(sid);
        const id = mgr.start({ kind: "general", prompt: "go" }, ctx);
        const task = mgr.poll(id)!;
        task.status = "completed";
        task.delivered = true;
        task.transcriptPath = "/tmp/none.jsonl";
        task.turnCount = task.resolved.maxTurns;
        const result = mgr.message(id, "more", ctx);
        expect(result.ok).toBe(true);
        expect(mgr.poll(id)!.status).toBe("running");
        mgr.kill(id);
    });

    test("M4b a finished agent whose result is not yet drained is not resumed", () => {
        const mgr = getBackgroundSubagentManager(sid);
        const id = mgr.start({ kind: "general", prompt: "go" }, ctx);
        const task = mgr.poll(id)!;
        task.status = "completed";
        task.delivered = false;
        task.summary = "first result";
        task.transcriptPath = "/tmp/none.jsonl";
        const result = mgr.message(id, "more", ctx);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toContain("not been delivered");
        expect(task.summary).toBe("first result");
    });

    test("M4c the parent learns what the user did, and nothing about its own SendMessage", () => {
        const mgr = getBackgroundSubagentManager(sid);
        const id = mgr.start({ kind: "general", prompt: "shakedown" }, ctx);
        const task = mgr.poll(id)!;

        mgr.message(id, "from the parent", ctx);
        task.mailbox.drain();
        expect(mgr.drainUserNotes()).toEqual([]);

        // Noted when the agent reads it, not when queued: ↑ can take it back.
        mgr.message(id, "the simpsons started playing", ctx, "user");
        expect(mgr.drainUserNotes()).toEqual([]);
        task.mailbox.drain();
        const [sent] = mgr.drainUserNotes();
        expect(sent).toContain(`The user sent ${id} this directly: «the simpsons started playing»`);
        expect(mgr.drainUserNotes()).toEqual([]);

        task.status = "completed";
        task.delivered = true;
        task.transcriptPath = "/tmp/none.jsonl";
        mgr.message(id, "keep going", ctx, "user");
        const [resumed] = mgr.drainUserNotes();
        expect(resumed).toContain(`The user resumed ${id} themselves with: «keep going»`);
        expect(resumed).toContain("Don't message, resume or stop it unless the user asks.");

        mgr.kill(id, "user");
        expect(task.stoppedByUser).toBe(true);
        const other = mgr.start({ kind: "explore", prompt: "x" }, ctx);
        mgr.kill(other);
        expect(mgr.poll(other)!.stoppedByUser).toBe(false);
    });

    test("M4d the parent's next turn reads the user's actions as notes", async () => {
        const mgr = getBackgroundSubagentManager(sid);
        const steered = mgr.start({ kind: "general", prompt: "shakedown" }, ctx);
        mgr.message(steered, "the simpsons started playing", ctx, "user");
        mgr.poll(steered)!.mailbox.drain();
        const stopped = mgr.start({ kind: "explore", prompt: "look" }, ctx);
        mgr.kill(stopped, "user");

        const { queryLoop } = await import("../pipeline/index.ts");
        const { newShapingFlags, newTurnState } = await import("../pipeline/state.ts");
        const state = {
            sessionId: sid,
            projectId: "p",
            projectRoot: await mkdtemp(join(tmpdir(), "ye-parent-")),
            mode: "AUTO",
            contextWindow: 128_000,
            history: [],
            sessionRules: [],
            denialTrail: null,
            compactedThisTurn: false,
            shapingFlags: newShapingFlags(),
            globalTurnIndex: 0,
            selectedMemory: [],
            turnState: newTurnState(),
            headless: true,
            ghostWaitFiredThisPrompt: false,
            ghostWaitSuppressNext: false,
        } as any;
        const provider = {
            id: "mock",
            capabilities: { promptCache: false, toolUse: true, vision: false },
            async *stream() {
                yield { type: "text.delta", text: "ok" };
                yield { type: "stop", reason: "end_turn" };
            },
            getContextSize: async () => 128_000,
        } as any;
        for await (const _ of queryLoop({
            provider,
            config: {
                defaultProvider: "mock",
                providers: { mock: { baseUrl: "https://x.test", apiKeyEnv: "K" } },
                defaultModel: { provider: "mock", model: "m" },
                compact: { threshold: 0.8, defaultMaxTokens: 16_384, minReplyTokens: 1024 },
                maxTurns: { master: 0, subagent: 25 },
                permissions: { defaultMode: "AUTO", rules: [], heuristicGating: false },
                verify: { enabled: false },
                gitStatus: { enabled: false, maxLines: 30 },
            },
            state,
            session: {
                sessionId: sid,
                path: "/tmp/x",
                appendEvent: async () => {},
                close: async () => {},
            },
            userPrompt: "how is it going",
        })) {
            // events are not under test
        }
        const notes = state.history
            .filter((m: any) => m.role === "user")
            .map((m: any) => m.content as string)
            .join("\n");
        expect(notes).toContain(`The user sent ${steered} this directly`);
        expect(notes).toContain(
            `The user stopped background subagent ${stopped} (explore) themselves`,
        );
        expect(notes).toContain("Don't restart it or redo its task unless the user asks.");
        expect(notes).not.toContain("100% gone");
        await rm(state.projectRoot, { recursive: true, force: true });
    });

    test("M5 a kind names a task only while it is unique", () => {
        const mgr = getBackgroundSubagentManager(sid);
        const first = mgr.start({ kind: "explore", prompt: "a" }, ctx);
        expect(mgr.find("explore")).toBe(mgr.poll(first)!);
        mgr.start({ kind: "explore", prompt: "b" }, ctx);
        expect(mgr.find("explore")).toContain("address one by id");
        expect(mgr.find("nope")).toContain('no background subagent with id or name "nope"');
    });

    test("M6 TaskStop on a subagent id or unique kind routes to KillAgent", () => {
        const mgr = getBackgroundSubagentManager(sid);
        const id = mgr.start({ kind: "verification", prompt: "check" }, ctx);
        expect(
            resolveToolAlias({ id: "1", name: "TaskStop", args: { task_id: id } as unknown }, sid),
        ).toEqual({ id: "1", name: "KillAgent", args: { task_id: id } });
        expect(
            resolveToolAlias(
                { id: "1", name: "TaskStop", args: { name: "verification" } as unknown },
                sid,
            ),
        ).toEqual({ id: "1", name: "KillAgent", args: { task_id: id } });
    });
});
