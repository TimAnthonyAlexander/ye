import { afterEach, beforeEach, expect, test } from "bun:test";
import { $ } from "bun";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../config/index.ts";
import type {
    Provider,
    ProviderCapabilities,
    ProviderEvent,
    ProviderInput,
} from "../providers/index.ts";
import type { SessionEvent, SessionHandle } from "../storage/index.ts";
import { replaySessionFile } from "../storage/replay.ts";
import { queryLoop } from "./index.ts";
import { newShapingFlags, newTurnState, type SessionState } from "./state.ts";

// Two turns: a tool call, then a reply.
class ScriptedProvider implements Provider {
    readonly id = "mock";
    readonly capabilities: ProviderCapabilities = {
        promptCache: true,
        toolUse: true,
        vision: false,
        serverSideWebSearch: false,
    };
    readonly inputs: ProviderInput[] = [];
    constructor(private readonly file: string) {}
    async *stream(input: ProviderInput): AsyncGenerator<ProviderEvent> {
        this.inputs.push(input);
        if (this.inputs.length === 1) {
            yield {
                type: "tool_call",
                id: "w1",
                name: "Write",
                args: { path: this.file, content: "x\n" },
            };
            yield { type: "stop", reason: "tool_use" };
            return;
        }
        yield { type: "text.delta", text: "done" };
        yield { type: "stop", reason: "end_turn" };
    }
    async getContextSize(): Promise<number> {
        return 128_000;
    }
}

let root: string;
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ye-replay-live-"));
    await $`git -C ${root} init -q`.quiet();
});
afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

test("a resumed session's history is exactly what the model was last sent", async () => {
    const jsonl = join(root, "session.jsonl");
    await writeFile(jsonl, "");
    const session: SessionHandle = {
        sessionId: "s",
        path: jsonl,
        appendEvent: async (event: SessionEvent) => {
            await appendFile(jsonl, `${JSON.stringify(event)}\n`);
        },
        close: async () => {},
    };
    const config: Config = {
        defaultProvider: "mock",
        providers: { mock: { baseUrl: "https://example.test", apiKeyEnv: "MOCK_KEY" } },
        defaultModel: { provider: "mock", model: "mock-model" },
        compact: { threshold: 0.8, defaultMaxTokens: 16_384, minReplyTokens: 1024 },
        maxTurns: { master: 0, subagent: 25 },
        permissions: { defaultMode: "AUTO", rules: [], heuristicGating: false },
    };
    const state: SessionState = {
        sessionId: `replay-live-${Math.random()}`,
        projectId: "p",
        projectRoot: root,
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
    };
    const provider = new ScriptedProvider(join(root, "a.txt"));
    for await (const _ of queryLoop({
        provider,
        config,
        state,
        session,
        userPrompt: "ultrathink: write a.txt",
        ultrathink: true,
    })) {
        // events are not under test
    }

    // The git status note and the ultrathink note were both in what was sent.
    const sent = provider.inputs.at(-1)!.messages.filter((m) => m.role !== "system");
    expect(sent.filter((m) => String(m.content).includes("<system-note")).length).toBe(2);

    const replayed = await replaySessionFile(jsonl);
    const shape = (m: { role: string; content?: unknown; tool_call_id?: string }) => [
        m.role,
        m.content ?? null,
        m.tool_call_id ?? null,
    ];
    expect(replayed.history.slice(0, sent.length).map(shape)).toEqual(sent.map(shape));
    expect(replayed.history.map(shape)).toEqual(state.history.map(shape));
});
