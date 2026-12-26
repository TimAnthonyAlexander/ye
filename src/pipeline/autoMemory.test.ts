import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../config/index.ts";
import * as memoryIndex from "../memory/memoryIndex.ts";
import type { MemoryEntry } from "../memory/memoryIndex.ts";
import type { Provider, ProviderEvent, ProviderInput } from "../providers/index.ts";
import type { SessionEvent, SessionHandle } from "../storage/index.ts";
import { GLOBAL_MEMORY_FILE } from "../storage/paths.ts";
import * as usage from "../storage/usage.ts";
import { restoreAutoMemory } from "./autoMemory.ts";
import { queryLoop } from "./index.ts";
import { newShapingFlags, newTurnState, type SessionState } from "./state.ts";
import { systemNote } from "./systemNote.ts";

const isPick = (input: ProviderInput): boolean =>
    String(input.messages[0]?.content).startsWith("You select memory files");

// Picks every listed memory whose title is a word of the message.
class PickingProvider implements Provider {
    readonly capabilities = {
        promptCache: false,
        toolUse: true,
        vision: false,
        serverSideWebSearch: false,
    };
    readonly inputs: ProviderInput[] = [];
    constructor(readonly id = "mock") {}

    async *stream(input: ProviderInput): AsyncIterable<ProviderEvent> {
        this.inputs.push({ ...input, messages: [...input.messages] });
        let text = "ok";
        if (isPick(input)) {
            const asked = String(input.messages[1]?.content);
            const query = asked.split("User query: ")[1]!.split("\n\n")[0]!;
            const hits = [...asked.matchAll(/^(\d+)\. (\w+)/gm)].filter((m) =>
                query.includes(m[2]!),
            );
            text = `[${hits.map((m) => m[1]).join(",")}]`;
        }
        yield { type: "text.delta", text };
        yield { type: "stop", reason: "end_turn" };
    }

    async getContextSize(): Promise<number> {
        return 128_000;
    }

    get picks(): ProviderInput[] {
        return this.inputs.filter(isPick);
    }

    get replies(): ProviderInput[] {
        return this.inputs.filter((i) => !isPick(i));
    }
}

let dir: string;
let index: MemoryEntry[];
let events: SessionEvent[];
let restore: () => void;

const save = async (title: string, content: string): Promise<void> => {
    const path = join(dir, `${title}.md`);
    await writeFile(path, content);
    index = [...index, { path, title, hook: `about ${title}` }];
};

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ye-auto-memory-"));
    index = [];
    events = [];
    const indexSpy = spyOn(memoryIndex, "parseMemoryIndex").mockImplementation(async (path) =>
        path === GLOBAL_MEMORY_FILE ? [] : index,
    );
    const usageSpy = spyOn(usage, "appendUsageRecord").mockResolvedValue(undefined);
    restore = () => {
        indexSpy.mockRestore();
        usageSpy.mockRestore();
    };
    await save("flags", "flags body");
    await save("commit", "commit body");
});

afterEach(async () => {
    restore();
    await rm(dir, { recursive: true, force: true });
});

const makeState = (overrides: Partial<SessionState> = {}): SessionState => ({
    sessionId: `auto-memory-${Math.random()}`,
    projectId: "p",
    projectRoot: dir,
    mode: "AUTO",
    contextWindow: 128_000,
    history: [],
    sessionRules: [],
    denialTrail: null,
    compactedThisTurn: false,
    shapingFlags: newShapingFlags(),
    globalTurnIndex: 0,
    selectedMemory: null,
    turnState: newTurnState(),
    headless: true,
    ghostWaitFiredThisPrompt: false,
    ghostWaitSuppressNext: false,
    ...overrides,
});

const session: SessionHandle = {
    sessionId: "s",
    path: "/tmp/auto-memory.jsonl",
    appendEvent: async (event) => void events.push(event),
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

const send = async (
    state: SessionState,
    provider: PickingProvider,
    userPrompt: string,
): Promise<void> => {
    for await (const _ of queryLoop({ provider, config, state, session, userPrompt })) {
        // events are not under test
    }
};

const systemOf = (input: ProviderInput): string =>
    input.messages
        .filter((m) => m.role === "system")
        .map((m) => m.content)
        .join("\n");

const conversationOf = (input: ProviderInput): string =>
    input.messages
        .filter((m) => m.role !== "system")
        .map((m) => m.content)
        .join("\n");

describe("auto-memory", () => {
    test("a later message loads what it needs into the conversation, and the system prompt stays the same", async () => {
        const state = makeState();
        const provider = new PickingProvider();
        await send(state, provider, "show flags in the hero");
        await send(state, provider, "commit it");

        const [first, second] = provider.replies;
        expect(systemOf(first!)).toContain("flags body");
        expect(systemOf(first!)).toContain("- commit (commit.md): about commit");
        expect(systemOf(first!)).not.toContain("commit body");
        expect(conversationOf(second!)).toContain("commit body");
        expect(systemOf(second!)).toBe(systemOf(first!));
    });

    test("a memory in the conversation is not offered again, until it is gone from it", async () => {
        const state = makeState();
        const provider = new PickingProvider();
        await send(state, provider, "show flags");
        await send(state, provider, "commit it");
        await send(state, provider, "commit again");
        // Both memories are loaded by then, so there was nothing to ask about.
        expect(provider.picks).toHaveLength(2);

        state.history = [];
        await send(state, provider, "commit once more");
        expect(conversationOf(provider.replies.at(-1)!)).toContain("commit body");
    });

    test("a memory saved after the session began is found, without changing the list", async () => {
        const state = makeState();
        const provider = new PickingProvider();
        await send(state, provider, "show flags");
        await save("deploy", "deploy body");
        await send(state, provider, "deploy it");

        const last = provider.replies.at(-1)!;
        expect(conversationOf(last)).toContain("deploy body");
        expect(systemOf(last)).toBe(systemOf(provider.replies[0]!));
    });

    test("a wakeup, a subagent and a local model make no pick", async () => {
        const started = { selectedMemory: [], memoryIndex: index };
        const woken = new PickingProvider();
        await send(makeState(started), woken, systemNote("commit job finished"));
        expect(woken.picks).toHaveLength(0);

        const subagent = new PickingProvider();
        const agentState = makeState({ selectedMemory: [], parentSessionId: "main" });
        await send(agentState, subagent, "commit it");
        expect(subagent.picks).toHaveLength(0);

        const local = new PickingProvider("llama");
        await send(makeState(started), local, "commit it");
        expect(local.picks).toHaveLength(0);
    });

    test("a resumed session sends the system prompt it was recorded with", async () => {
        const provider = new PickingProvider();
        await send(makeState(), provider, "show flags");
        const recorded = events.find((e) => e.type === "memory.selected") as unknown as {
            entries: { path: string; title: string }[];
            index: MemoryEntry[];
        };
        await save("deploy", "deploy body");

        const resumed = makeState();
        await restoreAutoMemory(resumed, { picks: recorded.entries, index: recorded.index });
        await send(resumed, provider, "hello");
        expect(systemOf(provider.replies.at(-1)!)).toBe(systemOf(provider.replies[0]!));
    });
});
