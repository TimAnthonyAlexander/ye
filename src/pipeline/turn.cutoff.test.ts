import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../config/types.ts";
import type {
    Message,
    Provider,
    ProviderCapabilities,
    ProviderEvent,
    ProviderInput,
} from "../providers/index.ts";
import { _wipeSessionCheckpoints } from "../storage/checkpoints.ts";
import type { SessionEvent, SessionHandle } from "../storage/index.ts";
import type { Event, StopReason } from "./events.ts";
import { newShapingFlags, newTurnState, type SessionState } from "./state.ts";
import { runTurn } from "./turn.ts";
import { clearVerifyChain } from "./verify.ts";

class MockProvider implements Provider {
    readonly id = "mock";
    readonly capabilities: ProviderCapabilities = {
        promptCache: false,
        toolUse: true,
        vision: false,
        serverSideWebSearch: false,
    };
    calls = 0;

    constructor(private readonly events: readonly ProviderEvent[]) {}

    async *stream(_input: ProviderInput): AsyncGenerator<ProviderEvent> {
        this.calls += 1;
        for (const event of this.events) yield event;
    }

    async countTokens(messages: readonly Message[]): Promise<number> {
        return Math.ceil(JSON.stringify(messages).length / 4);
    }

    async getContextSize(_model: string): Promise<number> {
        return 128_000;
    }
}

const textOnlyProvider = (): MockProvider =>
    new MockProvider([
        { type: "text.delta", text: "done" },
        { type: "stop", reason: "end_turn" },
    ]);

const PROJECT_ID = "cutoff-turn-project";

const makeConfig = (overrides: Partial<Config> = {}): Config => ({
    defaultProvider: "mock",
    providers: { mock: { baseUrl: "https://example.test", apiKeyEnv: "MOCK_KEY" } },
    defaultModel: { provider: "mock", model: "mock-model" },
    compact: { threshold: 0.5, defaultMaxTokens: 16_384, minReplyTokens: 1024 },
    maxTurns: { master: 100, subagent: 25 },
    permissions: { defaultMode: "AUTO", rules: [], heuristicGating: false },
    ...overrides,
});

const makeState = (
    projectRoot: string,
    sessionId: string,
    overrides: Partial<SessionState> = {},
): SessionState => ({
    sessionId,
    projectId: PROJECT_ID,
    projectRoot,
    mode: "AUTO",
    contextWindow: 128_000,
    history: [{ role: "user", content: "do the thing" }],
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

const makeSession = (): SessionHandle => ({
    sessionId: "cutoff-turn-session",
    path: "/tmp/cutoff-turn-session.jsonl",
    appendEvent: async (_event: SessionEvent): Promise<void> => {},
    close: async (): Promise<void> => {},
});

const collect = async (
    gen: AsyncGenerator<Event, StopReason>,
): Promise<{ events: Event[]; stopReason: StopReason }> => {
    const events: Event[] = [];
    while (true) {
        const result = await gen.next();
        if (result.done) return { events, stopReason: result.value };
        events.push(result.value);
    }
};

const lastContent = (state: SessionState): string => {
    const last = state.history[state.history.length - 1];
    return typeof last?.content === "string" ? last.content : "";
};

let workDir: string;
let sessionId: string;
let counter = 0;

beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "ye-turn-cutoff-test-"));
    counter += 1;
    sessionId = `cutoff-turn-session-${counter}`;
});

afterEach(async () => {
    clearVerifyChain(sessionId);
    await _wipeSessionCheckpoints(PROJECT_ID, sessionId);
    await rm(workDir, { recursive: true, force: true });
});

const runOnce = async (
    provider: MockProvider,
    config: Config,
    state: SessionState,
): Promise<{ events: Event[]; stopReason: StopReason }> =>
    collect(
        runTurn({
            provider,
            config,
            session: makeSession(),
            state,
            turnState: state.turnState,
            turnIndex: 0,
            maxTurns: 100,
            signal: new AbortController().signal,
        }),
    );

const cutOffProvider = (): MockProvider =>
    new MockProvider([
        { type: "text.delta", text: "Writing the page" },
        { type: "tool_call.starting", id: "t1", name: "Write" },
        { type: "stop", reason: "max_tokens" },
    ]);

const config = (): Config => makeConfig({ verify: { enabled: false } });

describe("a reply cut off at the output limit", () => {
    test("continues the chain with a reminder and a notice", async () => {
        const state = makeState(workDir, sessionId);
        const { events, stopReason } = await runOnce(cutOffProvider(), config(), state);
        expect(stopReason).toBe("continue");
        expect(lastContent(state)).toContain("cut off at the output token limit");
        expect(
            events.some(
                (e) =>
                    e.type === "recovery.retry" &&
                    e.kind === "output_limit" &&
                    e.action === "continued",
            ),
        ).toBe(true);
    });

    test("stops after two cut-offs in a row instead of looping", async () => {
        const state = makeState(workDir, sessionId);
        expect((await runOnce(cutOffProvider(), config(), state)).stopReason).toBe("continue");
        expect((await runOnce(cutOffProvider(), config(), state)).stopReason).toBe("continue");
        expect((await runOnce(cutOffProvider(), config(), state)).stopReason).toBe("end_turn");
    });

    test("a normal reply resets the count", async () => {
        const state = makeState(workDir, sessionId);
        await runOnce(cutOffProvider(), config(), state);
        await runOnce(cutOffProvider(), config(), state);
        await runOnce(textOnlyProvider(), config(), state);
        expect(state.outputCutoffsInARow).toBe(0);
        expect((await runOnce(cutOffProvider(), config(), state)).stopReason).toBe("continue");
    });
});
