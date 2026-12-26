import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../../config/index.ts";
import type { Message, Provider, ProviderEvent, ProviderInput } from "../../providers/index.ts";
import { replaySessionFile, reopenSessionFile, type SessionHandle } from "../../storage/index.ts";
import { newShapingFlags, newTurnState, type SessionState } from "../state.ts";
import { runManualCompact } from "./manualCompact.ts";
import {
    estimateTokens,
    historyTokens,
    isPast,
    measureRequest,
    meterFromReplay,
    requestTokens,
    setRequestOverhead,
} from "./tokens.ts";

const config = { defaultModel: { provider: "test", model: "m" } } as unknown as Config;

const newState = (history: Message[], contextWindow = 100_000): SessionState => ({
    sessionId: "s",
    projectId: "p",
    projectRoot: "/tmp",
    mode: "AUTO",
    contextWindow,
    history,
    sessionRules: [],
    denialTrail: null,
    compactedThisTurn: false,
    shapingFlags: newShapingFlags(),
    globalTurnIndex: 0,
    selectedMemory: [],
    headless: false,
    turnState: newTurnState(),
    ghostWaitFiredThisPrompt: false,
    ghostWaitSuppressNext: false,
});

// Summarizes, and refuses a prompt over `limit` tokens the way the API does.
const summarizer = (limit = Infinity): Provider & { readonly calls: ProviderInput[] } => {
    const calls: ProviderInput[] = [];
    return {
        calls,
        id: "test",
        capabilities: {
            promptCache: false,
            toolUse: true,
            vision: false,
            serverSideWebSearch: false,
        },
        async *stream(input: ProviderInput): AsyncIterable<ProviderEvent> {
            calls.push(input);
            const size = estimateTokens(input.messages);
            if (size > limit) {
                const message = `prompt is too long: ${size} tokens > ${limit} maximum`;
                const error = { kind: "prompt_too_long" as const, message, retryable: true };
                yield { type: "stop", reason: "error", error };
                return;
            }
            yield { type: "text.delta", text: `summary ${calls.length}` };
            yield { type: "stop", reason: "end_turn" };
        },
        getContextSize: async () => 100_000,
    };
};

let dir: string;
let session: SessionHandle;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ye-compaction-"));
    session = reopenSessionFile(join(dir, "s.jsonl"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

// One prompt answered with a tool call and a reply, live and in the file.
const say = async (state: SessionState, n: number, size = 400): Promise<void> => {
    const body = "x".repeat(size);
    const args = { command: `echo ${n}` };
    state.globalTurnIndex += 1;
    const call = {
        id: `c${n}`,
        type: "function" as const,
        function: { name: "Bash", arguments: JSON.stringify(args) },
    };
    state.history.push(
        { role: "user", content: `prompt ${n}` },
        { role: "assistant", content: null, tool_calls: [call] },
        { role: "tool", tool_call_id: call.id, content: body },
        { role: "assistant", content: `reply ${n}` },
    );
    for (const event of [
        { type: "user.message", content: `prompt ${n}` },
        { type: "prompt.start", firstTurnGlobalIdx: state.globalTurnIndex, preview: `prompt ${n}` },
        { type: "turn.start", turnIndex: 0 },
        { type: "model.toolCall", id: call.id, name: "Bash", args },
        { type: "tool.start", id: call.id, name: "Bash", args },
        { type: "tool.end", id: call.id, name: "Bash", result: { ok: true, value: body } },
        { type: "turn.end", stopReason: "continue" },
        { type: "turn.start", turnIndex: 1 },
        { type: "model.text", delta: `reply ${n}` },
        { type: "turn.end", stopReason: "end_turn" },
    ]) {
        await session.appendEvent(event);
    }
};

const compact = (state: SessionState, provider: Provider) =>
    runManualCompact({ state, session, provider, config, model: "m", focus: "" });

describe("a compaction survives a restart", () => {
    test("the resumed history is the compacted one; the chat view keeps everything", async () => {
        const state = newState([]);
        const provider = summarizer();
        for (const n of [1, 2, 3]) await say(state, n);
        expect((await compact(state, provider)).status).toBe("compacted");
        await say(state, 4);

        const once = await replaySessionFile(session.path);
        expect(once.history).toEqual(state.history);
        expect(once.history[0]?.content).toContain("summary 1");
        expect(once.transcript.filter((m) => m.role === "user")).toHaveLength(4);

        await compact(state, provider);
        await say(state, 5);
        const twice = await replaySessionFile(session.path);
        expect(twice.history).toEqual(state.history);
        expect(twice.history[0]?.content).toContain("summary 2");
        expect(twice.history.map((m) => m.content)).not.toContain("prompt 3");
    });

    test("rewinding behind a compaction brings the messages back, after it keeps the summary", async () => {
        const state = newState([]);
        for (const n of [1, 2, 3]) await say(state, n);
        await compact(state, summarizer());
        await say(state, 4);
        await say(state, 5);

        await session.appendEvent({ type: "rewind", upToPrompt: 4 });
        const after = await replaySessionFile(session.path);
        expect(after.history[0]?.content).toContain("summary 1");
        expect(after.history.at(-1)?.content).toBe("reply 4");

        await session.appendEvent({ type: "rewind", upToPrompt: 1 });
        const behind = await replaySessionFile(session.path);
        expect(behind.history.map((m) => m.role)).toEqual([
            "user",
            "assistant",
            "tool",
            "assistant",
        ]);
        expect(behind.history[0]?.content).toBe("prompt 1");
    });

    test("the last request's real size comes back, until a compaction makes it stale", async () => {
        const state = newState([]);
        for (const n of [1, 2, 3]) await say(state, n);
        const usage = {
            inputTokens: 2,
            outputTokens: 9,
            cacheReadTokens: 900,
            cacheCreationTokens: 98,
        };
        await session.appendEvent({ type: "model.usage", provider: "dario", usage });
        expect((await replaySessionFile(session.path)).promptTokens).toBe(1000);
        await compact(state, summarizer());
        expect((await replaySessionFile(session.path)).promptTokens).toBeNull();
    });
});

describe("a history larger than the model", () => {
    test("is summarized in parts, each small enough and none splitting a call from its result", async () => {
        const state = newState([]);
        for (let n = 1; n <= 12; n++) await say(state, n, 4000);
        const limit = Math.ceil(estimateTokens(state.history) / 3);
        const provider = summarizer(limit);
        expect((await compact(state, provider)).status).toBe("compacted");

        const accepted = provider.calls.filter((c) => estimateTokens(c.messages) <= limit);
        expect(accepted.length).toBeGreaterThan(2);
        for (const { messages } of accepted) {
            const calls = messages.flatMap((m) => m.tool_calls ?? []).map((c) => c.id);
            const results = messages.flatMap((m) => m.tool_call_id ?? []);
            expect(results).toEqual(calls);
        }
        const covered = accepted.flatMap((c) => c.messages.map((m) => m.content));
        for (let n = 1; n <= 11; n++) expect(covered).toContain(`prompt ${n}`);
        const summary = String(state.history[0]?.content);
        expect(summary.match(/summary \d+/g)).toHaveLength(accepted.length);
        expect((await replaySessionFile(session.path)).history).toEqual(state.history);
    });

    test("a summary that cannot be made is a failure with its reason, and changes nothing", async () => {
        const state = newState([]);
        for (const n of [1, 2, 3]) await say(state, n);
        const before = [...state.history];
        const result = await compact(state, summarizer(5));
        expect(result.status).toBe("failed");
        expect(result.error).toContain("prompt is too long");
        expect(state.history).toEqual(before);
        expect((await replaySessionFile(session.path)).history).toEqual(before);
    });
});

describe("the token meter", () => {
    const filled = (chars: number, window = 100_000): SessionState =>
        newState([{ role: "user", content: "x".repeat(chars) }], window);

    test("a request that measured larger than the guess moves the trigger with it", () => {
        const state = filled(200_000);
        expect(isPast(state, 0.78)).toBe(false);
        setRequestOverhead(state, 5_000);
        const guess = requestTokens(state);
        measureRequest(state, guess * 1.5);
        expect(requestTokens(state)).toBeGreaterThanOrEqual(Math.floor(guess * 1.5));
        expect(isPast(state, 0.78)).toBe(true);
    });

    test("a resumed session starts from the size it last sent", () => {
        const state = filled(200_000);
        state.tokenMeter = meterFromReplay(state.history, 92_000);
        expect(Math.abs(requestTokens(state) - 92_000)).toBeLessThanOrEqual(1);
        // Once the system prompt and tools are known, the total stays the same.
        setRequestOverhead(state, 10_000);
        expect(Math.abs(requestTokens(state) - 92_000)).toBeLessThanOrEqual(1);
        expect(historyTokens(state)).toBeLessThan(80_000);
        expect(meterFromReplay(state.history, null)).toBeUndefined();
    });

    test("one odd usage report cannot shrink the guess or blow it up", () => {
        const state = filled(40_000);
        const guess = requestTokens(state);
        measureRequest(state, 12);
        expect(requestTokens(state)).toBe(guess);
        measureRequest(state, guess * 50);
        expect(requestTokens(state)).toBeLessThanOrEqual(guess * 3 + 1);
    });

    test("a prompt and tools that nearly fill a small window do not compact every turn", () => {
        const state = filled(8_000, 32_000);
        setRequestOverhead(state, 26_000);
        expect(requestTokens(state)).toBeGreaterThan(0.78 * 32_000);
        expect(isPast(state, 0.78)).toBe(false);
        state.history.push({ role: "user", content: "x".repeat(16_000) });
        expect(isPast(state, 0.78)).toBe(true);
    });
});
