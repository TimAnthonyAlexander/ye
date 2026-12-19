import { describe, expect, test } from "bun:test";
import type { Config } from "../config/types.ts";
import { queryLoop } from "../pipeline/index.ts";
import { newShapingFlags, newTurnState, type SessionState } from "../pipeline/state.ts";
import type {
    Provider,
    ProviderCapabilities,
    ProviderEvent,
    ProviderInput,
} from "../providers/index.ts";
import type { SessionEvent, SessionHandle } from "../storage/index.ts";
import { resolveAgent } from "./catalogue.ts";

class RecordingProvider implements Provider {
    readonly id = "mock";
    readonly capabilities: ProviderCapabilities = {
        promptCache: true,
        toolUse: true,
        vision: false,
        serverSideWebSearch: false,
    };
    readonly inputs: ProviderInput[] = [];
    async *stream(input: ProviderInput): AsyncGenerator<ProviderEvent> {
        this.inputs.push(input);
        yield { type: "text.delta", text: "ok" };
        yield { type: "stop", reason: "end_turn" };
    }
    async getContextSize(): Promise<number> {
        return 128_000;
    }
}

const config: Config = {
    defaultProvider: "mock",
    providers: { mock: { baseUrl: "https://example.test", apiKeyEnv: "MOCK_KEY" } },
    defaultModel: { provider: "mock", model: "mock-model", effort: "high" },
    compact: { threshold: 0.8, defaultMaxTokens: 16_384, minReplyTokens: 1024 },
    maxTurns: { master: 0, subagent: 25 },
    permissions: { defaultMode: "NORMAL", rules: [], heuristicGating: false },
    gitStatus: { enabled: false, maxLines: 30 },
};

const session: SessionHandle = {
    sessionId: "fork-cache",
    path: "/tmp/fork-cache.jsonl",
    appendEvent: async (_event: SessionEvent): Promise<void> => {},
    close: async (): Promise<void> => {},
};

const baseState = (overrides: Partial<SessionState>): SessionState => ({
    sessionId: `fork-cache-${Math.random()}`,
    projectId: "fork-cache",
    projectRoot: "/tmp/ye-fork-cache-none",
    mode: "NORMAL",
    contextWindow: 128_000,
    history: [],
    sessionRules: [],
    denialTrail: null,
    compactedThisTurn: false,
    shapingFlags: newShapingFlags(),
    globalTurnIndex: 0,
    selectedMemory: [],
    turnState: newTurnState(),
    headless: false,
    ghostWaitFiredThisPrompt: false,
    ghostWaitSuppressNext: false,
    ...overrides,
});

const drain = async (gen: AsyncGenerator<unknown>): Promise<void> => {
    for await (const _ of gen) {
        // events are not under test
    }
};

describe("a fork's first request", () => {
    test("starts with exactly what the parent's last request sent", async () => {
        const parent = new RecordingProvider();
        // With memory the parent sends two system blocks; the fork repeats both.
        const parentState = baseState({
            selectedMemory: [{ path: "/m/a.md", title: "a", content: "remember a" }],
        });
        await drain(
            queryLoop({
                provider: parent,
                config,
                state: parentState,
                session,
                userPrompt: "look at the parser",
            }),
        );
        const sent = parent.inputs.at(-1)!;

        const resolved = resolveAgent(
            {
                kind: "fork",
                prompt: "draft the tests",
                seedHistory: parentState.history,
                forkBase: parentState.lastRequest!,
            },
            parentState.projectRoot,
            25,
        );
        // The fields runInProcess builds the subagent's state from.
        const forkProvider = new RecordingProvider();
        await drain(
            queryLoop({
                provider: forkProvider,
                config,
                state: baseState({
                    mode: "AUTO",
                    history: [...resolved.seedHistory],
                    parentSessionId: parentState.sessionId,
                    allowedTools: resolved.allowedTools,
                    systemPromptOverride: resolved.systemPrompt,
                    activeModel: resolved.model!,
                    effortOverride: resolved.effort!,
                }),
                session,
                userPrompt: resolved.userPrompt,
                maxTurnsOverride: resolved.maxTurns,
            }),
        );
        const fork = forkProvider.inputs[0]!;

        expect(fork.model).toBe(sent.model);
        expect(sent.messages[1]?.role).toBe("system");
        expect(fork.messages.slice(0, 2)).toEqual(sent.messages.slice(0, 2));
        expect(fork.tools?.map((t) => t.name)).toEqual(sent.tools?.map((t) => t.name));
        expect(fork.tools).toEqual(sent.tools!);
        expect(fork.providerOptions?.["effort"]).toBe(sent.providerOptions?.["effort"]);
        // Everything the parent sent, then the parent's reply, then the task.
        expect(fork.messages.slice(0, sent.messages.length)).toEqual([...sent.messages]);
    });
});
