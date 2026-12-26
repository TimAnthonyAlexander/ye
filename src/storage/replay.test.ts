import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPickedMemory } from "./memoryPick.ts";
import { replaySessionFile } from "./replay.ts";

let workDir: string;

beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "ye-replay-"));
});

afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
});

const writeJsonl = async (events: ReadonlyArray<Record<string, unknown>>): Promise<string> => {
    const path = join(workDir, "session.jsonl");
    const lines = events.map((e) => JSON.stringify(e)).join("\n");
    await writeFile(path, `${lines}\n`, "utf8");
    return path;
};

describe("replaySessionFile", () => {
    test("the memory list and pick come back, files read again; a session without a list has none", async () => {
        const kept = join(workDir, "kept.md");
        const gone = join(workDir, "gone.md");
        await writeFile(kept, "remember this", "utf8");
        const entries = [
            { path: kept, title: "kept" },
            { path: gone, title: "gone" },
        ];
        const index = entries.map((e) => ({ ...e, hook: `about ${e.title}` }));
        const path = await writeJsonl([
            { type: "user.message", content: "go" },
            { type: "memory.selected", entries, index },
        ]);
        const out = await replaySessionFile(path);
        expect(out.memory).toEqual({ picks: entries, index });
        expect(await loadPickedMemory(out.memory!.picks)).toEqual([
            { path: kept, title: "kept", content: "remember this" },
        ]);
        const never = await writeJsonl([{ type: "user.message", content: "go" }]);
        expect((await replaySessionFile(never)).memory).toBeNull();
        const older = await writeJsonl([{ type: "memory.selected", entries }]);
        expect((await replaySessionFile(older)).memory).toBeNull();
    });

    // A session once took a second prompt while a call ran, and every request
    // after it, resumed or not, was refused for the unanswered call.
    test("a call cut off by another prompt is answered in place, by its result once it came", async () => {
        const call = (id: string) => ({ type: "model.toolCall", id, name: "Bash", args: { id } });
        const cutOff = [
            { type: "user.message", content: "go" },
            { type: "prompt.start", firstTurnGlobalIdx: 1 },
            { type: "turn.start", turnIndex: 0 },
            call("a"),
            call("b"),
            { type: "tool.start", id: "a", name: "Bash", args: {} },
            { type: "user.message", content: "how far?" },
            { type: "prompt.start", firstTurnGlobalIdx: 2 },
            { type: "turn.start", turnIndex: 0 },
            { type: "note", content: "git status" },
            { type: "turn.end", stopReason: "error" },
        ];
        const shape = (m: { role: string; content: string | null; tool_call_id?: string }) => [
            m.role,
            m.tool_call_id ?? m.content,
        ];
        const order = [
            ["user", "go"],
            ["assistant", null],
            ["tool", "a"],
            ["tool", "b"],
            ["user", "how far?"],
            ["user", "git status"],
        ];
        const out = await replaySessionFile(await writeJsonl(cutOff));
        expect(out.history.map(shape)).toEqual(order);
        expect(out.history[2]?.content).toContain("No result was recorded");
        expect(out.prompts[1]?.historyIdx).toBe(4);

        const late = await replaySessionFile(
            await writeJsonl([
                ...cutOff,
                { type: "tool.end", id: "a", name: "Bash", result: { ok: true, value: "built" } },
            ]),
        );
        expect(late.history.map(shape)).toEqual(order);
        expect(late.history[2]?.content).toBe("built");
        expect(late.toolCalls).toEqual([
            { id: "a", name: "Bash", args: { id: "a" }, resultOk: true, resultText: "built" },
        ]);
    });

    test("a call still running when the session died is answered at the end", async () => {
        const out = await replaySessionFile(
            await writeJsonl([
                { type: "user.message", content: "go" },
                { type: "turn.start", turnIndex: 0 },
                { type: "model.toolCall", id: "a", name: "Bash", args: {} },
                { type: "tool.start", id: "a", name: "Bash", args: {} },
            ]),
        );
        expect(out.history.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
    });

    test("notes come back where they were added, so history matches what was sent", async () => {
        const path = await writeJsonl([
            { type: "user.message", content: "go" },
            { type: "prompt.start", firstTurnGlobalIdx: 1 },
            { type: "turn.start", turnIndex: 0 },
            { type: "note", content: "<system-note>clean</system-note>" },
            { type: "model.toolCall", id: "a", name: "Bash", args: { command: "sleep 1" } },
            { type: "tool.start", id: "a", name: "Bash", args: {} },
            { type: "tool.end", id: "a", name: "Bash", result: { ok: true, value: "started" } },
            { type: "note", content: "<system-note>verify failed</system-note>" },
            { type: "turn.end", stopReason: "continue" },
            { type: "turn.start", turnIndex: 1 },
            { type: "note", content: "<system-note>bash-1 finished</system-note>" },
            { type: "model.text", delta: "done" },
            { type: "turn.end", stopReason: "end_turn" },
        ]);
        const out = await replaySessionFile(path);
        expect(out.history.map((m) => [m.role, m.content])).toEqual([
            ["user", "go"],
            ["user", "<system-note>clean</system-note>"],
            ["assistant", null],
            ["tool", "started"],
            ["user", "<system-note>verify failed</system-note>"],
            ["user", "<system-note>bash-1 finished</system-note>"],
            ["assistant", "done"],
        ]);
        expect(out.prompts[0]?.historyIdx).toBe(0);
    });

    test("a goal still set at the end comes back; a met or cleared one does not", async () => {
        const active = await writeJsonl([
            { type: "goal.set", condition: "first" },
            { type: "goal.update", status: "met", condition: "first", reason: "done" },
            { type: "goal.set", condition: "second" },
            { type: "goal.update", status: "not_met", condition: "second", reason: "no" },
        ]);
        expect((await replaySessionFile(active)).goal).toBe("second");
        const cleared = await writeJsonl([
            { type: "goal.set", condition: "x" },
            { type: "goal.cleared" },
        ]);
        expect((await replaySessionFile(cleared)).goal).toBeNull();
    });

    test("keeps the mode each user message was sent in", async () => {
        const path = await writeJsonl([
            { type: "user.message", content: "plan it", mode: "PLAN" },
            { type: "user.message", content: "do it", mode: "AUTO" },
            { type: "user.message", content: "old session" },
        ]);
        const out = await replaySessionFile(path);
        expect(out.history.map((m) => out.userModes.get(m))).toEqual(["PLAN", "AUTO", undefined]);
    });

    test("marks a tool call the user was asked about", async () => {
        const path = await writeJsonl([
            { type: "user.message", content: "go" },
            { type: "turn.start", turnIndex: 0 },
            { type: "model.toolCall", id: "a", name: "Bash", args: { command: "ls" } },
            { type: "model.toolCall", id: "b", name: "Bash", args: { command: "rm x" } },
            {
                type: "permission.prompt",
                payload: { reason: "tool_use", toolCall: { id: "b", name: "Bash", args: {} } },
            },
            { type: "tool.start", id: "a", name: "Bash", args: {} },
            { type: "tool.end", id: "a", name: "Bash", result: { ok: true, value: "" } },
            { type: "tool.end", id: "b", name: "Bash", result: { ok: true, value: "" } },
            { type: "turn.end", stopReason: "end_turn" },
        ]);
        const out = await replaySessionFile(path);
        expect(out.toolCalls.map((tc) => tc.prompted === true)).toEqual([false, true]);
    });

    test("restores pasted images and an image a Read returned", async () => {
        const image = {
            path: "/store/abc.png",
            mediaType: "image/png" as const,
            width: 10,
            height: 10,
            originalWidth: 10,
            originalHeight: 10,
            tag: 1,
        };
        const path = await writeJsonl([
            { type: "user.message", content: "see [Image #1]", images: [image] },
            { type: "turn.start", turnIndex: 0 },
            { type: "model.toolCall", id: "r", name: "Read", args: { path: "/a.png" } },
            { type: "tool.start", id: "r", name: "Read", args: {} },
            {
                type: "tool.end",
                id: "r",
                name: "Read",
                result: { ok: true, value: { kind: "image", text: "<read>", image } },
            },
            { type: "turn.end", stopReason: "end_turn" },
        ]);
        const out = await replaySessionFile(path);
        expect(out.history[0]).toEqual({
            role: "user",
            content: "see [Image #1]",
            images: [image],
        });
        expect(out.history[2]).toEqual({
            role: "tool",
            tool_call_id: "r",
            content: "<read>",
            images: [image],
        });
        expect(out.toolCalls[0]?.resultText).toBe("<read>");
    });

    test("rebuilds a simple user→assistant exchange", async () => {
        const path = await writeJsonl([
            { type: "user.message", content: "hello" },
            { type: "turn.start", turnIndex: 0 },
            { type: "model.text", delta: "hi " },
            { type: "model.text", delta: "there" },
            { type: "turn.end", stopReason: "end_turn" },
        ]);
        const out = await replaySessionFile(path);
        expect(out.history.length).toBe(2);
        expect(out.history[0]).toEqual({ role: "user", content: "hello" });
        expect(out.history[1]).toEqual({ role: "assistant", content: "hi there" });
        expect(out.turnsCompleted).toBe(1);
    });

    test("reattaches reasoning_details to the assistant message", async () => {
        const details = [
            {
                type: "reasoning.text",
                text: "Step 1: think",
                format: "anthropic-claude-v1",
                index: 0,
                signature: "sig-1",
            },
        ] as const;
        const path = await writeJsonl([
            { type: "user.message", content: "hi" },
            { type: "turn.start", turnIndex: 0 },
            { type: "model.reasoningDetails", details },
            { type: "model.text", delta: "hello" },
            { type: "turn.end", stopReason: "end_turn" },
        ]);
        const out = await replaySessionFile(path);
        expect(out.history[1]).toEqual({
            role: "assistant",
            content: "hello",
            reasoning_details: details,
        });
    });

    test("reasoning_details survive across multiple turns and tool calls", async () => {
        const detailsT1 = [{ type: "reasoning.text", text: "t1-thinking", index: 0 }] as const;
        const detailsT2 = [{ type: "reasoning.text", text: "t2-thinking", index: 0 }] as const;
        const path = await writeJsonl([
            { type: "user.message", content: "do it" },
            { type: "turn.start", turnIndex: 0 },
            { type: "model.reasoningDetails", details: detailsT1 },
            {
                type: "model.toolCall",
                id: "t1",
                name: "Read",
                args: { path: "/tmp/a" },
            },
            { type: "tool.start", id: "t1", name: "Read", args: { path: "/tmp/a" } },
            {
                type: "tool.end",
                id: "t1",
                name: "Read",
                result: { ok: true, value: "contents" },
            },
            { type: "turn.end", stopReason: "continue" },
            { type: "turn.start", turnIndex: 1 },
            { type: "model.reasoningDetails", details: detailsT2 },
            { type: "model.text", delta: "done" },
            { type: "turn.end", stopReason: "end_turn" },
        ]);
        const out = await replaySessionFile(path);
        const assistants = out.history.filter((m) => m.role === "assistant");
        expect(assistants).toHaveLength(2);
        expect(assistants[0]?.reasoning_details).toEqual(detailsT1);
        expect(assistants[1]?.reasoning_details).toEqual(detailsT2);
    });

    test("rewind truncates assistant messages including their reasoning_details", async () => {
        const path = await writeJsonl([
            { type: "user.message", content: "first" },
            {
                type: "prompt.start",
                firstTurnGlobalIdx: 1,
                preview: "first",
                ts: "2025-01-01T00:00:00Z",
            },
            { type: "turn.start", turnIndex: 0 },
            {
                type: "model.reasoningDetails",
                details: [{ type: "reasoning.text", text: "keep me", index: 0 }],
            },
            { type: "model.text", delta: "first answer" },
            { type: "turn.end", stopReason: "end_turn" },
            { type: "user.message", content: "second" },
            {
                type: "prompt.start",
                firstTurnGlobalIdx: 2,
                preview: "second",
                ts: "2025-01-01T00:00:01Z",
            },
            { type: "turn.start", turnIndex: 1 },
            {
                type: "model.reasoningDetails",
                details: [{ type: "reasoning.text", text: "drop me", index: 0 }],
            },
            { type: "model.text", delta: "second answer" },
            { type: "turn.end", stopReason: "end_turn" },
            { type: "rewind", upToPrompt: 1, firstTurnGlobalIdx: 2 },
            { type: "user.message", content: "redo" },
        ]);
        const out = await replaySessionFile(path);
        // After rewind: only the first user→assistant exchange survives, plus
        // the post-rewind user message.
        const assistants = out.history.filter((m) => m.role === "assistant");
        expect(assistants).toHaveLength(1);
        expect((assistants[0]?.reasoning_details ?? [])[0]).toMatchObject({ text: "keep me" });
    });

    test("rebuilds a turn with tool calls and results", async () => {
        const path = await writeJsonl([
            { type: "user.message", content: "read the file" },
            { type: "turn.start", turnIndex: 0 },
            {
                type: "model.toolCall",
                id: "t1",
                name: "Read",
                args: { path: "/tmp/foo" },
            },
            { type: "tool.start", id: "t1", name: "Read", args: { path: "/tmp/foo" } },
            {
                type: "tool.end",
                id: "t1",
                name: "Read",
                result: { ok: true, value: "file content" },
            },
            { type: "turn.end", stopReason: "continue" },
            { type: "turn.start", turnIndex: 1 },
            { type: "model.text", delta: "Done." },
            { type: "turn.end", stopReason: "end_turn" },
        ]);
        const out = await replaySessionFile(path);
        // user → assistant(tool_calls) → tool result → assistant("Done.")
        expect(out.history.length).toBe(4);
        expect(out.history[0]?.role).toBe("user");
        expect(out.history[1]?.role).toBe("assistant");
        expect(out.history[1]?.tool_calls?.length).toBe(1);
        expect(out.history[2]?.role).toBe("tool");
        expect(out.history[2]?.tool_call_id).toBe("t1");
        expect(out.history[3]).toEqual({ role: "assistant", content: "Done." });
        expect(out.toolCalls.length).toBe(1);
        expect(out.toolCalls[0]?.name).toBe("Read");
    });

    test("captures mode changes mid-session", async () => {
        const path = await writeJsonl([
            { type: "user.message", content: "plan it" },
            { type: "mode.changed", mode: "PLAN" },
            { type: "turn.end", stopReason: "end_turn" },
        ]);
        const out = await replaySessionFile(path);
        expect(out.mode).toBe("PLAN");
    });

    test("captures prompt boundaries and maxGlobalTurnIndex", async () => {
        const path = await writeJsonl([
            { type: "user.message", content: "first" },
            { type: "prompt.start", firstTurnGlobalIdx: 1, preview: "first" },
            { type: "turn.start", turnIndex: 0 },
            { type: "model.text", delta: "ok" },
            { type: "turn.end", stopReason: "end_turn" },
            { type: "user.message", content: "second" },
            { type: "prompt.start", firstTurnGlobalIdx: 2, preview: "second" },
            { type: "turn.start", turnIndex: 0 },
            { type: "model.text", delta: "done" },
            { type: "turn.end", stopReason: "end_turn" },
        ]);
        const out = await replaySessionFile(path);
        expect(out.prompts.length).toBe(2);
        expect(out.prompts[0]?.firstTurnGlobalIdx).toBe(1);
        expect(out.prompts[0]?.historyIdx).toBe(0);
        expect(out.prompts[1]?.firstTurnGlobalIdx).toBe(2);
        expect(out.prompts[1]?.historyIdx).toBe(2);
        expect(out.maxGlobalTurnIndex).toBe(2);
    });

    test("rewind event truncates history at the target prompt", async () => {
        const path = await writeJsonl([
            { type: "user.message", content: "first" },
            { type: "prompt.start", firstTurnGlobalIdx: 1, preview: "first" },
            { type: "turn.start", turnIndex: 0 },
            { type: "model.text", delta: "first answer" },
            { type: "turn.end", stopReason: "end_turn" },
            { type: "user.message", content: "second" },
            { type: "prompt.start", firstTurnGlobalIdx: 2, preview: "second" },
            { type: "turn.start", turnIndex: 0 },
            { type: "model.text", delta: "second answer" },
            { type: "turn.end", stopReason: "end_turn" },
            // Rewind back to before prompt #1 (the second one).
            { type: "rewind", upToPrompt: 1, firstTurnGlobalIdx: 2 },
            // New activity after rewind.
            { type: "user.message", content: "third (post-rewind)" },
            { type: "prompt.start", firstTurnGlobalIdx: 2, preview: "third" },
            { type: "turn.start", turnIndex: 0 },
            { type: "model.text", delta: "third answer" },
            { type: "turn.end", stopReason: "end_turn" },
        ]);
        const out = await replaySessionFile(path);
        // Should have: first user, first assistant, third user, third assistant.
        expect(out.history.length).toBe(4);
        expect(out.history[0]?.content).toBe("first");
        expect(out.history[1]?.content).toBe("first answer");
        expect(out.history[2]?.content).toBe("third (post-rewind)");
        expect(out.history[3]?.content).toBe("third answer");
        // prompts[] reflects the post-rewind set: prompt 0 (first) + post-
        // rewind prompt (newly assigned ordinal 1).
        expect(out.prompts.length).toBe(2);
    });

    test("captures the most recent session.title event", async () => {
        const path = await writeJsonl([
            { type: "user.message", content: "fix the login button" },
            { type: "session.title", title: "Fix login button" },
            { type: "model.text", delta: "ok" },
            { type: "turn.end", stopReason: "end_turn" },
        ]);
        const out = await replaySessionFile(path);
        expect(out.title).toBe("Fix login button");
    });

    test("returns null title when no session.title event present", async () => {
        const path = await writeJsonl([
            { type: "user.message", content: "hello" },
            { type: "turn.end", stopReason: "end_turn" },
        ]);
        const out = await replaySessionFile(path);
        expect(out.title).toBeNull();
    });

    test("ignores corrupted lines", async () => {
        const path = join(workDir, "corrupt.jsonl");
        await writeFile(
            path,
            `${JSON.stringify({ type: "user.message", content: "ok" })}\n` +
                "this is not json\n" +
                `${JSON.stringify({ type: "model.text", delta: "yes" })}\n` +
                `${JSON.stringify({ type: "turn.end", stopReason: "end_turn" })}\n`,
            "utf8",
        );
        const out = await replaySessionFile(path);
        expect(out.history.length).toBe(2);
        expect(out.history[0]?.content).toBe("ok");
        expect(out.history[1]?.content).toBe("yes");
    });
});
