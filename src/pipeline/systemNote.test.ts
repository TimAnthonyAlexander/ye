import { describe, expect, test } from "bun:test";
import { stripNotes, systemNote } from "./systemNote.ts";

describe("systemNote", () => {
    test("states its source, is set apart from what precedes it, and trims the body", () => {
        expect(systemNote("  working tree clean\n")).toBe(
            '\n\n<system-note from="ye" hidden-from-user="true">\nworking tree clean\n</system-note>',
        );
        expect(`i restarted you${systemNote("x")}`).toStartWith("i restarted you\n\n<system-note");
    });
});

describe("stripNotes", () => {
    test("removes notes in the current and both older forms, keeping what the user typed", () => {
        const typed = "fix the bug";
        expect(stripNotes(`${typed}${systemNote("dictated")}`)).toBe(typed);
        expect(stripNotes(`${typed}\n\n<system-note>old</system-note>`)).toBe(typed);
        expect(stripNotes(`<system-reminder>\ngit status\n</system-reminder>\n${typed}`)).toBe(
            typed,
        );
    });

    test("a message that is only a note strips to nothing", () => {
        expect(stripNotes(systemNote("A background bash task finished."))).toBe("");
    });

    test("does not pair a tag with the other kind's closing tag", () => {
        const text = "<system-note>a</system-reminder> b <system-note>c</system-note>";
        expect(stripNotes(text)).toBe("");
        expect(stripNotes("<system-reminder>a</system-note> keep")).toBe(
            "<system-reminder>a</system-note> keep",
        );
    });
});
