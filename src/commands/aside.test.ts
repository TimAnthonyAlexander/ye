import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import type { Config } from "../config/index.ts";
import { newShapingFlags } from "../pipeline/state.ts";
import { chainTools } from "../pipeline/chainTools.ts";
import type { SessionState } from "../pipeline/state.ts";
import type { Message, Provider, ProviderEvent, ProviderInput } from "../providers/index.ts";
import { runAside } from "./aside.ts";

const provider = (chunks: readonly string[]): Provider =>
    ({
        id: "test",
        capabilities: { serverSideWebSearch: false },
        getContextSize: async () => 200_000,
        stream: async function* (): AsyncGenerator<ProviderEvent> {
            for (const text of chunks) yield { type: "text.delta", text };
            yield { type: "stop", reason: "end_turn" };
        },
    }) as unknown as Provider;

const makeState = (history: Message[]): SessionState =>
    ({
        sessionId: "s",
        projectId: "p",
        projectRoot: tmpdir(),
        mode: "NORMAL",
        contextWindow: 200_000,
        history,
        sessionRules: [],
        denialTrail: null,
        compactedThisTurn: false,
        ghostWaitFiredThisPrompt: false,
        ghostWaitSuppressNext: false,
        shapingFlags: newShapingFlags(),
        selectedMemory: [],
        turnState: { readFiles: new Map(), todos: [] },
        headless: false,
        globalTurnIndex: 0,
    }) as unknown as SessionState;

const config = {
    defaultModel: { provider: "test", model: "m" },
} as unknown as Config;

const run = (state: SessionState, question = "what is the cwd?") =>
    runAside({
        state,
        provider: provider(["off ", "the ", "record"]),
        config,
        question,
        onDelta: () => {},
    });

const capturing = (events: readonly ProviderEvent[]) => {
    const inputs: ProviderInput[] = [];
    const asked = {
        ...provider([]),
        stream: async function* (input: ProviderInput): AsyncGenerator<ProviderEvent> {
            inputs.push(input);
            yield* events;
        },
    } as unknown as Provider;
    return { asked, inputs };
};

describe("runAside", () => {
    it("returns the streamed answer", async () => {
        const answer = await run(makeState([{ role: "user", content: "hi" }]));
        expect(answer).toBe("off the record");
    });

    it("leaves conversation history untouched", async () => {
        const history: Message[] = [
            { role: "user", content: "hi" },
            { role: "assistant", content: "hello" },
        ];
        const state = makeState(history);
        const before = JSON.stringify(state.history);
        await run(state);
        expect(state.history).toHaveLength(2);
        expect(JSON.stringify(state.history)).toBe(before);
    });

    it("streams deltas to the caller", async () => {
        const seen: string[] = [];
        await runAside({
            state: makeState([]),
            provider: provider(["a", "b"]),
            config,
            question: "q",
            onDelta: (d) => {
                seen.push(d);
            },
        });
        expect(seen).toEqual(["a", "b"]);
    });

    it("sends the question after the assembled context without storing it", async () => {
        const { asked, inputs } = capturing([
            { type: "text.delta", text: "a" },
            { type: "stop", reason: "end_turn" },
        ]);
        const state = makeState([{ role: "user", content: "earlier" }]);
        await runAside({
            state,
            provider: asked,
            config,
            question: "side question",
            onDelta: () => {},
        });
        const last = inputs[0]?.messages.at(-1);
        expect(last?.role).toBe("user");
        expect(last?.content).toContain("side question");
        expect(state.history).toHaveLength(1);
        expect(inputs[0]?.tools).toEqual(chainTools(state, config, asked, "m"));
    });

    // The APIs answer 400 to a call without a result right after it.
    it("asked while tools run, every open call gets a stand-in and history stays as it was", async () => {
        const call = (id: string) => ({
            id,
            type: "function" as const,
            function: { name: "Bash", arguments: "{}" },
        });
        const { asked, inputs } = capturing([
            { type: "text.delta", text: "building" },
            { type: "stop", reason: "end_turn" },
        ]);
        const state = makeState([
            { role: "user", content: "go" },
            { role: "assistant", content: null, tool_calls: [call("a"), call("b")] },
            { role: "tool", tool_call_id: "a", content: "ok" },
        ]);
        await runAside({
            state,
            provider: asked,
            config,
            question: "how far?",
            onDelta: () => {},
        });
        const sent = inputs[0]!.messages.filter((m) => m.role !== "system");
        expect(sent.map((m) => [m.role, m.tool_call_id])).toEqual([
            ["user", undefined],
            ["assistant", undefined],
            ["tool", "a"],
            ["tool", "b"],
            ["user", undefined],
        ]);
        expect(sent[3]?.content).toContain("still running");
        expect(state.history).toHaveLength(3);
    });

    it("a refused request fails with its message instead of an empty answer", async () => {
        const { asked } = capturing([
            {
                type: "stop",
                reason: "error",
                error: { kind: "bad_request", message: "no good", retryable: false },
            },
        ]);
        const asking = runAside({
            state: makeState([]),
            provider: asked,
            config,
            question: "q",
            onDelta: () => {},
        });
        expect(asking).rejects.toThrow("no good");
        await asking.catch(() => {});
    });
});
