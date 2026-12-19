import { describe, expect, test } from "bun:test";
import { stripNotes } from "../pipeline/systemNote.ts";
import { DICTATION_NOTE, withDictationNote } from "./dictationNote.ts";

describe("dictation note", () => {
    test("rides after the prompt as a system note, set apart by a blank line", () => {
        const sent = withDictationNote("fix the log in bug");
        expect(sent.startsWith('fix the log in bug\n\n<system-note from="ye"')).toBe(true);
        expect(sent.endsWith(DICTATION_NOTE)).toBe(true);
    });

    test("is taken back out for the replayed bubble, in this and the older form", () => {
        expect(stripNotes(withDictationNote("hey there"))).toBe("hey there");
        const older =
            "hey there\n\n<system-note>The user dictated this message with …</system-note>";
        expect(stripNotes(older)).toBe("hey there");
    });
});
