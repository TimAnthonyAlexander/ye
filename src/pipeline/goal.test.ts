import { describe, expect, test } from "bun:test";
import type { Config } from "../config/types.ts";
import type {
    Message,
    Provider,
    ProviderCapabilities,
    ProviderEvent,
    ProviderInput,
} from "../providers/index.ts";
import type { SessionEvent, SessionHandle } from "../storage/index.ts";
import type { Event, StopReason } from "./events.ts";
import {
    applyGoalCheck,
    formatGoalAge,
    goalStatusText,
    MAX_IDLE_CHECKS,
    newGoal,
    parseGoalArgs,
    parseVerdict,
    recordIdleCheck,
    renderTranscript,
} from "./goal.ts";
import { newShapingFlags, newTurnState, type SessionState } from "./state.ts";
import { runTurn } from "./turn.ts";

const makeState = (overrides: Partial<SessionState> = {}): SessionState => ({
    sessionId: `goal-${Math.random()}`,
    projectId: "goal-test",
    projectRoot: "/tmp/ye-goal-test-none",
    mode: "AUTO",
    contextWindow: 128_000,
    history: [{ role: "user", content: "fix the tests" }],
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

describe("parseGoalArgs", () => {
    test("empty is status, the clear words clear, anything else sets", () => {
        expect(parseGoalArgs("  ")).toEqual({ kind: "status" });
        for (const word of ["clear", "STOP", "off", "reset", "none", "cancel"]) {
            expect(parseGoalArgs(word)).toEqual({ kind: "clear" });
        }
        expect(parseGoalArgs(" all tests pass ")).toEqual({
            kind: "set",
            condition: "all tests pass",
        });
    });

    test("a condition over 4000 characters is refused", () => {
        expect(parseGoalArgs("x".repeat(4001)).kind).toBe("error");
    });
});

describe("parseVerdict", () => {
    test("reads the JSON object, tolerating text around it", () => {
        expect(parseVerdict('Sure. {"verdict": "not met", "reason": "2 tests fail"}')).toEqual({
            verdict: "not_met",
            reason: "2 tests fail",
        });
        expect(parseVerdict('{"verdict":"MET","reason":"bun test exits 0"}')?.verdict).toBe("met");
    });

    test("no object or an unknown verdict is no answer", () => {
        expect(parseVerdict("I think it is done")).toBeNull();
        expect(parseVerdict('{"verdict":"maybe"}')).toBeNull();
        expect(parseVerdict("{not json}")).toBeNull();
    });
});

describe("applyGoalCheck", () => {
    test("not met keeps the goal and tells the model why", () => {
        const state = makeState({ goal: newGoal("tests pass") });
        const out = applyGoalCheck(state, { verdict: "not_met", reason: "1 test fails" });
        expect(out.continueChain).toBe(true);
        expect(state.goal?.checks).toBe(1);
        expect(String(state.history.at(-1)?.content)).toContain("1 test fails");
    });

    test("met clears the goal and records it", () => {
        const state = makeState({ goal: newGoal("tests pass", 0) });
        const out = applyGoalCheck(state, { verdict: "met", reason: "exit 0" }, 120_000);
        expect(out.continueChain).toBe(false);
        expect(state.goal).toBeUndefined();
        expect(state.lastGoal).toMatchObject({ outcome: "met", durationMs: 120_000, checks: 1 });
        expect(goalStatusText(state)).toContain("was met");
    });

    test("no answer stops the chain and keeps the goal", () => {
        const state = makeState({ goal: newGoal("tests pass") });
        const out = applyGoalCheck(state, null);
        expect(out).toMatchObject({ status: "check_failed", continueChain: false });
        expect(state.goal).toBeDefined();
    });
});

describe("recordIdleCheck", () => {
    test("pauses after checks in a row with no tool call between them", () => {
        const goal = newGoal("x");
        goal.workSinceCheck = 2;
        expect(recordIdleCheck(goal)).toBe(true);
        for (let i = 1; i < MAX_IDLE_CHECKS; i++) expect(recordIdleCheck(goal)).toBe(true);
        expect(recordIdleCheck(goal)).toBe(false);
        expect(goal.paused).toBe(true);
    });

    test("work in between resets the count", () => {
        const goal = newGoal("x");
        recordIdleCheck(goal);
        recordIdleCheck(goal);
        goal.workSinceCheck = 1;
        recordIdleCheck(goal);
        expect(goal.idleChecks).toBe(0);
    });
});

test("formatGoalAge", () => {
    expect(formatGoalAge(30_000)).toBe("<1m");
    expect(formatGoalAge(4 * 60_000)).toBe("4m");
    expect(formatGoalAge(125 * 60_000)).toBe("2h05m");
});

test("renderTranscript keeps the newest part of a long conversation", () => {
    const history: Message[] = [
        { role: "user", content: "a".repeat(70_000) },
        { role: "assistant", content: "the end" },
    ];
    const text = renderTranscript(history);
    expect(text.length).toBeLessThan(61_000);
    expect(text.endsWith("[assistant]\nthe end")).toBe(true);
});

// The main model answers in text only; the judge is told apart by its system
// prompt and answers from a script.
class ScriptedProvider implements Provider {
    readonly id = "mock";
    readonly capabilities: ProviderCapabilities = {
        promptCache: false,
        toolUse: true,
        vision: false,
        serverSideWebSearch: false,
    };
    judgeCalls = 0;
    constructor(private readonly verdicts: readonly string[]) {}
    async *stream(input: ProviderInput): AsyncGenerator<ProviderEvent> {
        const system = input.messages[0]?.content;
        if (typeof system === "string" && system.startsWith("You check whether a goal")) {
            const reply = this.verdicts[this.judgeCalls] ?? "";
            this.judgeCalls += 1;
            yield { type: "text.delta", text: reply };
            yield { type: "stop", reason: "end_turn" };
            return;
        }
        yield { type: "text.delta", text: "working on it" };
        yield { type: "stop", reason: "end_turn" };
    }
    async getContextSize(): Promise<number> {
        return 128_000;
    }
}

const config: Config = {
    defaultProvider: "mock",
    providers: { mock: { baseUrl: "https://example.test", apiKeyEnv: "MOCK_KEY" } },
    defaultModel: { provider: "mock", model: "mock-model" },
    compact: { threshold: 0.5, defaultMaxTokens: 16_384, minReplyTokens: 1024 },
    maxTurns: { master: 100, subagent: 25 },
    permissions: { defaultMode: "AUTO", rules: [], heuristicGating: false },
    gitStatus: { enabled: false, maxLines: 30 },
};

const session: SessionHandle = {
    sessionId: "goal-session",
    path: "/tmp/goal-session.jsonl",
    appendEvent: async (_event: SessionEvent): Promise<void> => {},
    close: async (): Promise<void> => {},
};

const turn = async (
    provider: Provider,
    state: SessionState,
): Promise<{ events: Event[]; stop: StopReason }> => {
    const gen = runTurn({
        provider,
        config,
        session,
        state,
        turnState: state.turnState,
        turnIndex: 0,
        maxTurns: 100,
        signal: new AbortController().signal,
    });
    const events: Event[] = [];
    while (true) {
        const next = await gen.next();
        if (next.done) return { events, stop: next.value };
        events.push(next.value);
    }
};

describe("a turn with a goal", () => {
    test("not met turns the end of the chain into another turn", async () => {
        const state = makeState({ goal: newGoal("tests pass") });
        state.goal!.workSinceCheck = 1;
        const provider = new ScriptedProvider(['{"verdict":"not_met","reason":"tests not run"}']);
        const { events, stop } = await turn(provider, state);
        expect(stop).toBe("continue");
        expect(events.find((e) => e.type === "goal.update")).toMatchObject({
            status: "not_met",
            reason: "tests not run",
        });
    });

    test("met ends the chain and clears the goal", async () => {
        const state = makeState({ goal: newGoal("tests pass") });
        const provider = new ScriptedProvider(['{"verdict":"met","reason":"exit 0 shown"}']);
        const { stop } = await turn(provider, state);
        expect(stop).toBe("end_turn");
        expect(state.goal).toBeUndefined();
    });

    test("a subagent never checks a goal", async () => {
        const state = makeState({ goal: newGoal("tests pass"), parentSessionId: "parent" });
        const provider = new ScriptedProvider([]);
        await turn(provider, state);
        expect(provider.judgeCalls).toBe(0);
    });

    test("without a goal nothing is checked", async () => {
        const provider = new ScriptedProvider([]);
        const { stop } = await turn(provider, makeState());
        expect(stop).toBe("end_turn");
        expect(provider.judgeCalls).toBe(0);
    });
});
