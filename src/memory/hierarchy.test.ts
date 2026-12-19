import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { notesFileLabel, readNotesHierarchy } from "./hierarchy.ts";

let dir: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ye-notes-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("notesFileLabel", () => {
    test("a plain file is its name", async () => {
        writeFileSync(join(dir, "YE.md"), "notes");
        expect(await notesFileLabel(dir, join(dir, "YE.md"))).toBe("YE.md");
    });

    test("a symlink names its target inside the project", async () => {
        writeFileSync(join(dir, "YE.md"), "notes");
        symlinkSync("YE.md", join(dir, "CLAUDE.md"));
        expect(await notesFileLabel(dir, join(dir, "CLAUDE.md"))).toBe(
            "CLAUDE.md, a symlink to YE.md",
        );
    });

    test("a target outside the project is absolute", async () => {
        const outside = mkdtempSync(join(tmpdir(), "ye-notes-out-"));
        try {
            mkdirSync(join(dir, "repo"));
            writeFileSync(join(outside, "shared.md"), "notes");
            symlinkSync(join(outside, "shared.md"), join(dir, "repo", "CLAUDE.md"));
            const label = await notesFileLabel(join(dir, "repo"), join(dir, "repo", "CLAUDE.md"));
            expect(label).toStartWith("CLAUDE.md, a symlink to /");
            expect(label).toEndWith("shared.md");
        } finally {
            rmSync(outside, { recursive: true, force: true });
        }
    });
});

describe("readNotesHierarchy", () => {
    test("the project heading says where symlinked notes live", async () => {
        writeFileSync(join(dir, "YE.md"), "Use tabs.");
        symlinkSync("YE.md", join(dir, "CLAUDE.md"));
        const notes = await readNotesHierarchy(dir);
        expect(notes).toContain("----- project (CLAUDE.md, a symlink to YE.md) -----\n\nUse tabs.");
    });
});
