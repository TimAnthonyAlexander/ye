import { describe, expect, test } from "bun:test";
import { DICTATION_NOTE, stripDictationNote, withDictationNote } from "./dictationNote.ts";

describe("dictation note", () => {
    test("rides after the prompt as a system note", () => {
        const sent = withDictationNote("fix the log in bug");
        expect(sent.startsWith("fix the log in bug\n\n")).toBe(true);
        expect(sent.endsWith(DICTATION_NOTE)).toBe(true);
    });

    test("is taken back out for the replayed bubble", () => {
        expect(stripDictationNote(withDictationNote("hey there"))).toBe("hey there");
    });

    test("leaves other system notes alone", () => {
        const other = "hi\n\n<system-note>something else</system-note>";
        expect(stripDictationNote(other)).toBe(other);
    });
});
