import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../config/index.ts";
import type {
    Message,
    Provider,
    ProviderCapabilities,
    ProviderEvent,
    ProviderInput,
} from "../providers/index.ts";
import type { SessionEvent, SessionHandle } from "../storage/index.ts";
import { replaySessionFile } from "../storage/replay.ts";
import type { Event } from "./events.ts";
import { queryLoop } from "./index.ts";
import { newShapingFlags, newTurnState, type SessionState } from "./state.ts";
import { stoppedTurnNote } from "./stoppedTurn.ts";

class ScriptedProvider implements Provider {
    readonly id = "mock";
    readonly capabilities: ProviderCapabilities = {
        promptCache: false,
        toolUse: true,
        vision: false,
        serverSideWebSearch: false,
    };
    constructor(private readonly events: readonly ProviderEvent[]) {}
    async *stream(_input: ProviderInput): AsyncGenerator<ProviderEvent> {
        for (const event of this.events) yield event;
    }
    async countTokens(messages: readonly Message[]): Promise<number> {
        return Math.ceil(JSON.stringify(messages).length / 4);
    }
    async getContextSize(_model: string): Promise<number> {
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
    verify: { enabled: false },
};

const run = async (
    projectRoot: string,
    provider: Provider,
    onEvent?: (evt: Event, controller: AbortController) => void,
): Promise<{ state: SessionState; events: Event[]; recorded: SessionEvent[] }> => {
    const state: SessionState = {
        sessionId: "s",
        projectId: "p",
        projectRoot,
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
        headless: false,
        ghostWaitFiredThisPrompt: false,
        ghostWaitSuppressNext: false,
    };
    const recorded: SessionEvent[] = [];
    const session: SessionHandle = {
        sessionId: "s",
        path: "/tmp/s.jsonl",
        appendEvent: async (event) => {
            recorded.push(event);
        },
        close: async () => {},
    };
    const controller = new AbortController();
    const events: Event[] = [];
    for await (const evt of queryLoop({
        provider,
        config,
        state,
        session,
        userPrompt: "resume subagent-4",
        signal: controller.signal,
    })) {
        events.push(evt);
        onEvent?.(evt, controller);
    }
    return { state, events, recorded };
};

const lastUserText = (state: SessionState): string => {
    const last = state.history[state.history.length - 1]!;
    expect(last.role).toBe("user");
    return last.content as string;
};

let workDir: string;
beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "ye-stopped-"));
    await writeFile(join(workDir, "a.ts"), "x\n", "utf8");
});
afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
});

describe("a stopped turn", () => {
    test("a stop mid-reply keeps the text and records the calls and the reasoning", async () => {
        const provider = new ScriptedProvider([
            { type: "reasoning.delta", text: "I should resume subagent-4 with SendMessage." },
            { type: "text.delta", text: "Resuming the shakedown agent." },
            { type: "tool_call", id: "tc-0", name: "KillAgent", args: { task_id: "subagent-3" } },
            { type: "tool_call.starting", id: "tc-1", name: "SendMessage" },
            { type: "stop", reason: "abort" },
        ]);
        const { state, events, recorded } = await run(workDir, provider);

        const note = lastUserText(state);
        expect(note).toContain("The user stopped your last turn on purpose");
        expect(note).toContain(
            'These tool calls were written but never ran:\nKillAgent {"task_id":"subagent-3"}',
        );
        expect(note).toContain("You were writing a call to SendMessage; it never ran.");
        expect(note).toContain("I should resume subagent-4 with SendMessage.");
        expect(note).toContain("Do not retry what you were doing");
        // The text the user saw stays as the reply; the unrun calls do not.
        expect(state.history[1]).toEqual({
            role: "assistant",
            content: "Resuming the shakedown agent.",
        });
        expect(state.history.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
        expect(events.at(-1)).toEqual({ type: "turn.end", stopReason: "user_cancel" });

        // A resume rebuilds the same history.
        const jsonl = join(workDir, "s.jsonl");
        await writeFile(jsonl, recorded.map((e) => JSON.stringify(e)).join("\n") + "\n");
        const replayed = await replaySessionFile(jsonl);
        expect(replayed.history).toEqual(state.history);
    });

    test("a stop while a tool runs names the calls and skips the rest of the turn", async () => {
        const provider = new ScriptedProvider([
            { type: "tool_call", id: "tc-1", name: "Glob", args: { pattern: "*.ts" } },
            { type: "stop", reason: "tool_use" },
        ]);
        const { state, events, recorded } = await run(workDir, provider, (evt, controller) => {
            if (evt.type === "tool.start") controller.abort();
        });

        const note = lastUserText(state);
        expect(note).toContain("These tool calls were running");
        expect(note).toContain('Glob {"pattern":"*.ts"}');
        expect(events.filter((e) => e.type === "turn.start")).toHaveLength(1);
        expect(events.at(-1)).toEqual({ type: "turn.end", stopReason: "user_cancel" });

        const jsonl = join(workDir, "s.jsonl");
        await writeFile(jsonl, recorded.map((e) => JSON.stringify(e)).join("\n") + "\n");
        expect((await replaySessionFile(jsonl)).history).toEqual(state.history);
    });

    test("a stop before anything was under way still says so", () => {
        const note = stoppedTurnNote({ reasoning: "" });
        expect(note).toContain("No tool call or reasoning of yours was under way");
    });
});
