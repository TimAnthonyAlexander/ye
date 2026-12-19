import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HISTORY_FILE, PROJECTS_DIR, USAGE_FILE } from "../storage/paths.ts";
import { hashContent, recordFile } from "../tools/fs.ts";
import type { TurnState } from "../tools/types.ts";
import { appendedByYe, changedFilesNote, diffSnippet } from "./changedFiles.ts";

let dir: string;
let turnState: TurnState;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ye-changed-"));
    turnState = { readFiles: new Map(), todos: [] };
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

const track = async (name: string, content: string): Promise<string> => {
    const path = join(dir, name);
    await writeFile(path, content, "utf8");
    await recordFile(turnState, path, content);
    return path;
};

describe("diffSnippet", () => {
    test("numbers lines as the file reads now and marks removals", () => {
        const before = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].join("\n");
        const after = ["a", "b", "c", "D", "e", "f", "g", "h", "j"].join("\n");
        expect(diffSnippet(before, after).split("\n")).toEqual([
            "2\tb",
            "3\tc",
            "-\td",
            "4+\tD",
            "5\te",
            "6\tf",
            "7\tg",
            "8\th",
            "-\ti",
            "9\tj",
        ]);
    });

    test("far-apart changes are separated by an ellipsis", () => {
        const lines = Array.from({ length: 20 }, (_, i) => `l${i + 1}`);
        const after = lines.map((l) => (l === "l2" || l === "l18" ? l.toUpperCase() : l));
        expect(diffSnippet(lines.join("\n"), after.join("\n")).split("\n")).toEqual([
            "1\tl1",
            "-\tl2",
            "2+\tL2",
            "3\tl3",
            "4\tl4",
            "…",
            "16\tl16",
            "17\tl17",
            "-\tl18",
            "18+\tL18",
            "19\tl19",
            "20\tl20",
        ]);
    });
});

describe("changedFilesNote", () => {
    test("nothing changed means no note and no read", async () => {
        await track("same.ts", "const a = 1;\n");
        expect(await changedFilesNote(turnState, dir)).toBeNull();
    });

    test("a change on disk is shown as a diff and becomes the new record", async () => {
        const path = await track("a.ts", "one\ntwo\nthree\n");
        await writeFile(path, "one\nTWO\nthree\n", "utf8");
        const note = await changedFilesNote(turnState, dir);
        expect(note).toContain("a.ts changed on disk since you last read or wrote it:");
        expect(note).toContain("1\tone\n-\ttwo\n2+\tTWO\n3\tthree\n</system-note>");
        expect(note).toContain("Keep these changes");
        expect(turnState.readFiles.get(path)?.hash).toBe(hashContent("one\nTWO\nthree\n"));
        expect(await changedFilesNote(turnState, dir)).toBeNull();
    });

    test("a rewrite with the same content only refreshes the stat", async () => {
        const path = await track("touch.ts", "x\n");
        await Bun.sleep(5);
        await writeFile(path, "x\n", "utf8");
        expect(await changedFilesNote(turnState, dir)).toBeNull();
        expect(turnState.readFiles.has(path)).toBe(true);
    });

    test("a deleted file is reported and forgotten", async () => {
        const path = await track("gone.ts", "x\n");
        await unlink(path);
        expect(await changedFilesNote(turnState, dir)).toContain("gone.ts no longer exists.");
        expect(turnState.readFiles.has(path)).toBe(false);
    });

    test("a change too large to show asks for a re-Read and drops the record", async () => {
        const path = await track("big.ts", "start\n");
        const huge = Array.from({ length: 2000 }, (_, i) => `line ${i}`).join("\n");
        await writeFile(path, huge, "utf8");
        const note = await changedFilesNote(turnState, dir);
        expect(note).toContain("too much to show here. Read it again before editing it.");
        expect(turnState.readFiles.has(path)).toBe(false);
    });

    test("Ye's own transcripts and logs are never reported", async () => {
        const project = join(PROJECTS_DIR, `changed-test-${crypto.randomUUID()}`);
        const transcript = join(project, "sessions", "s.jsonl");
        const memory = join(project, "memory", "note.md");
        try {
            await mkdir(join(project, "sessions"), { recursive: true });
            await mkdir(join(project, "memory"), { recursive: true });
            for (const path of [transcript, memory]) {
                await writeFile(path, "one\n");
                await recordFile(turnState, path, "one\n");
                await writeFile(path, "one\ntwo\n");
            }
            const note = await changedFilesNote(turnState, dir);
            expect(note).not.toContain("s.jsonl");
            expect(note).toContain("note.md changed on disk");
        } finally {
            await rm(project, { recursive: true, force: true });
        }
        expect(appendedByYe(HISTORY_FILE)).toBe(true);
        expect(appendedByYe(USAGE_FILE)).toBe(true);
        const sidechain = join(PROJECTS_DIR, "x", "sessions", "p", "sidechains", "a.jsonl");
        expect(appendedByYe(sidechain)).toBe(true);
        expect(appendedByYe(join(PROJECTS_DIR, "x", "memory", "sessions.md"))).toBe(false);
    });

    test("a file tracked by hash alone says it changed without a diff", async () => {
        const path = join(dir, "mention.ts");
        await writeFile(path, "a\n", "utf8");
        turnState.readFiles.set(path, { hash: hashContent("a\n") });
        expect(await changedFilesNote(turnState, dir)).toBeNull();
        await writeFile(path, "b\n", "utf8");
        expect(await changedFilesNote(turnState, dir)).toContain(
            "mention.ts changed on disk since you last read it. Read it again before editing it.",
        );
    });
});
