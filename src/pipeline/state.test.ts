import { describe, expect, test } from "bun:test";
import type { SessionHandle } from "../storage/index.ts";
import { saveSeenFiles } from "./seenFiles.ts";
import {
    newShapingFlags,
    newTurnState,
    recordDenial,
    resetConversation,
    resetDenialTrail,
    type SessionState,
} from "./state.ts";

const makeState = (overrides: Partial<SessionState> = {}): SessionState => ({
    sessionId: "s",
    projectId: "p",
    projectRoot: "/tmp",
    mode: "PLAN",
    contextWindow: 100_000,
    history: [],
    sessionRules: [],
    denialTrail: null,
    compactedThisTurn: false,
    shapingFlags: newShapingFlags(),
    globalTurnIndex: 0,
    selectedMemory: null,
    headless: false,
    turnState: newTurnState(),
    ghostWaitFiredThisPrompt: false,
    ghostWaitSuppressNext: false,
    ...overrides,
});

describe("recordDenial / resetDenialTrail", () => {
    test("T1 recordDenial on null trail seeds { tool, count: 1 }", () => {
        const s = makeState();
        expect(s.denialTrail).toBeNull();
        recordDenial(s, "Edit");
        expect(s.denialTrail).toEqual({ tool: "Edit", count: 1 });
    });

    test("T2 recordDenial for the same tool consecutively increments count", () => {
        const s = makeState();
        recordDenial(s, "Edit");
        recordDenial(s, "Edit");
        recordDenial(s, "Edit");
        expect(s.denialTrail).toEqual({ tool: "Edit", count: 3 });
    });

    test("T3 recordDenial for a different tool resets to { newTool, count: 1 }", () => {
        const s = makeState();
        recordDenial(s, "Edit");
        recordDenial(s, "Edit");
        expect(s.denialTrail?.count).toBe(2);
        recordDenial(s, "Bash");
        expect(s.denialTrail).toEqual({ tool: "Bash", count: 1 });
    });

    test("T4 resetDenialTrail clears the trail to null", () => {
        const s = makeState({ denialTrail: { tool: "Edit", count: 2 } });
        resetDenialTrail(s);
        expect(s.denialTrail).toBeNull();
    });

    test("T5 mutation contract: same state reference, only denialTrail changes", () => {
        const s = makeState();
        const before = s;
        recordDenial(s, "Edit");
        expect(s).toBe(before); // same reference (state is mutated, not replaced)
        // Other fields are untouched.
        expect(s.sessionId).toBe("s");
        expect(s.mode).toBe("PLAN");
        expect(s.history).toEqual([]);
    });
});

describe("resetConversation", () => {
    test("forgets the files the old conversation read, so the new one cannot edit them unread", async () => {
        const s = makeState({
            history: [{ role: "user", content: "hi" }],
            savedSeenFiles: new Map([["/tmp/a.ts", "h1"]]),
            lastGitStatusHash: "g",
        });
        s.turnState.readFiles.set("/tmp/a.ts", { hash: "h1" });
        s.turnState.todos = [{ content: "x", status: "pending" }];

        resetConversation(s);

        expect(s.history).toEqual([]);
        expect(s.turnState.readFiles.size).toBe(0);
        expect(s.turnState.todos).toEqual([]);
        expect(s.lastGitStatusHash).toBeUndefined();

        const events: unknown[] = [];
        const session = {
            appendEvent: async (e: unknown) => void events.push(e),
        } as unknown as SessionHandle;
        await saveSeenFiles(s, session);
        expect(events).toEqual([]);
    });
});
