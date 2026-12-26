import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assemble, capNotes, SMALL_NOTES_MAX_CHARS } from "./assemble.ts";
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

describe("auto-memory", () => {
    test("is a system block of its own, after an unchanged main block", async () => {
        const { systemPromptOverride: _, parentSessionId: __, ...main } = subagentState(false);
        const without = await assemble({ state: main, model: "m", providerId: "x" });
        const withMemory = await assemble({
            state: {
                ...main,
                selectedMemory: [{ path: "/m/a.md", title: "a", content: "remember a" }],
            },
            model: "m",
            providerId: "x",
        });
        expect(withMemory[0]).toEqual(without[0]!);
        expect(withMemory[1]?.role).toBe("system");
        expect(withMemory[1]?.content).toContain("remember a");
        expect(without[1]?.role).toBe("user");
    });

    test("lists every memory, loaded or not; the small prompt gets only the loaded ones", async () => {
        const { systemPromptOverride: _, parentSessionId: __, ...main } = subagentState(false);
        const state: SessionState = {
            ...main,
            memoryIndex: [
                { path: "/m/a.md", title: "A", hook: "hook a" },
                { path: "/m/b.md", title: "B", hook: "never run the hook" },
            ],
            selectedMemory: [{ path: "/m/a.md", title: "A", content: "remember a" }],
        };
        const full = await assemble({ state, model: "m", providerId: "x" });
        expect(full[1]?.content).toContain(
            "In /m:\n- A (a.md): hook a\n- B (b.md): never run the hook",
        );
        expect(full[1]?.content).toContain("remember a");
        const small = await assemble({ state, model: "qwen", providerId: "llama" });
        expect(small[1]?.content).toContain("remember a");
        expect(small[1]?.content).not.toContain("never run the hook");
    });

    test("a fork's list of system blocks is sent as that many blocks", async () => {
        const messages = await assemble({
            state: { ...subagentState(false), systemPromptOverride: ["main", "memory"] },
            model: "m",
            providerId: "x",
        });
        expect(messages.slice(0, 3)).toEqual([
            { role: "system", content: "main" },
            { role: "system", content: "memory" },
            { role: "user", content: "go" },
        ]);
    });
});

describe("project notes under the small prompt", () => {
    const longNotes = `# Notes\n\nFirst rule.\n\n## Later\n\n${"x".repeat(SMALL_NOTES_MAX_CHARS)}\n`;

    test("capNotes leaves short notes alone", () => {
        expect(capNotes("short", 100)).toBe("short");
    });

    test("capNotes cuts at a heading and says it was cut", () => {
        const text = `# A\n\n${"a".repeat(60)}\n\n# B\n\n${"b".repeat(60)}`;
        const out = capNotes(text, 100);
        expect(out).toContain("a".repeat(60));
        expect(out).not.toContain("# B");
        expect(out).toContain("Project notes cut to fit");
    });

    test("llama gets the notes capped; a large-window provider gets them whole", async () => {
        const dir = await mkdtemp(join(tmpdir(), "ye-assemble-long-"));
        try {
            await writeFile(join(dir, "CLAUDE.md"), longNotes);
            const state: SessionState = {
                ...subagentState(true),
                projectRoot: dir,
                contextWindow: 131_072,
            };
            const [small] = await assemble({ state, model: "qwen", providerId: "llama" });
            const [full] = await assemble({ state, model: "m", providerId: "openrouter" });
            expect(String(small?.content).length).toBeLessThan(SMALL_NOTES_MAX_CHARS + 1000);
            expect(small?.content).toContain("Project notes cut to fit");
            expect(full?.content).toContain("x".repeat(SMALL_NOTES_MAX_CHARS));
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
