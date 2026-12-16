import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assemble } from "./assemble.ts";
import { newShapingFlags, newTurnState, type SessionState } from "./state.ts";

let root: string;

beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "ye-assemble-"));
    await writeFile(join(root, "CLAUDE.md"), "Project rule: tabs are forbidden.\n");
});

afterAll(async () => {
    await rm(root, { recursive: true, force: true });
});

const subagentState = (includeNotes: boolean): SessionState => ({
    sessionId: "s",
    projectId: "p",
    projectRoot: root,
    mode: "AUTO",
    contextWindow: 100_000,
    history: [{ role: "user", content: "go" }],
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
    parentSessionId: "parent",
    systemPromptOverride: "You are a custom agent.",
    ...(includeNotes ? { includeNotes: true } : {}),
});

describe("assemble with a systemPromptOverride", () => {
    test("a custom agent gets the project notes after its own prompt", async () => {
        const [system] = await assemble({
            state: subagentState(true),
            model: "m",
            providerId: "x",
        });
        expect(system?.content).toStartWith("You are a custom agent.");
        expect(system?.content).toContain("tabs are forbidden");
    });

    test("omitClaudeMd (or a built-in kind) gets the override verbatim", async () => {
        const [system] = await assemble({
            state: subagentState(false),
            model: "m",
            providerId: "x",
        });
        expect(system?.content).toBe("You are a custom agent.");
    });
});
