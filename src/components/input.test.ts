/**
 * Tests for input.tsx pure logic.
 *
 * Ink does not ship a headless test renderer.
 * We test the exported pure functions directly using Bun's built-in test runner.
 */

import { describe, expect, test } from "bun:test";
import {
    buildVisualRows,
    caretCell,
    findCursorRow,
    killToLineEnd,
    killToLineStart,
    lineEnd,
    lineStart,
    moveVertical,
    nextCodePoint,
    nextWordStart,
    normalizePaste,
    prevWordStart,
} from "./input.tsx";

describe("nextCodePoint", () => {
    test("steps over one code unit", () => {
        expect(nextCodePoint("abc", 1)).toBe(2);
    });
    test("steps over a whole surrogate pair", () => {
        expect(nextCodePoint("a😂b", 1)).toBe(3);
    });
    test("stays at the end", () => {
        expect(nextCodePoint("ab", 2)).toBe(2);
    });
});

describe("normalizePaste", () => {
    test("converts CRLF to LF", () => {
        expect(normalizePaste("hello\r\nworld")).toBe("hello\nworld");
    });

    test("converts lone CR to LF", () => {
        expect(normalizePaste("hello\rworld")).toBe("hello\nworld");
    });

    test("leaves LF unchanged", () => {
        expect(normalizePaste("hello\nworld")).toBe("hello\nworld");
    });

    test("handles mixed line endings", () => {
        expect(normalizePaste("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
    });

    test("returns empty string for empty input", () => {
        expect(normalizePaste("")).toBe("");
    });
});

describe("prevWordStart", () => {
    test("returns 0 when cursor is at start", () => {
        expect(prevWordStart("hello world", 0)).toBe(0);
    });

    test("skips back to previous word start", () => {
        // "hello world", cursor at 7 (between words)
        expect(prevWordStart("hello world", 7)).toBe(6);
    });

    test("skips past spaces to find word start", () => {
        // "hello   world", cursor at 10 (at 'w')
        expect(prevWordStart("hello   world", 10)).toBe(8);
    });

    test("finds start of current word when cursor is mid-word", () => {
        // "  hello", cursor at 4 (first 'l') — word starts at index 2 ('h')
        expect(prevWordStart("  hello", 4)).toBe(2);
    });

    test("handles newline as word separator", () => {
        expect(prevWordStart("hello\nworld", 7)).toBe(6);
    });
});

describe("nextWordStart", () => {
    test("returns length when cursor at end", () => {
        expect(nextWordStart("hello", 5)).toBe(5);
    });

    test("finds next word start from middle of word", () => {
        // "hello world", cursor at 2 (in "hello")
        expect(nextWordStart("hello world", 2)).toBe(6);
    });

    test("skips spaces to find next word", () => {
        // "hello   world", cursor at 5 (at first space)
        expect(nextWordStart("hello   world", 5)).toBe(8);
    });

    test("returns length when no next word", () => {
        expect(nextWordStart("hello   ", 5)).toBe(8);
    });
});

describe("lineStart", () => {
    test("returns 0 on a single-line buffer", () => {
        expect(lineStart("hello world", 7)).toBe(0);
    });

    test("returns 0 when the cursor is at the very start", () => {
        expect(lineStart("\nabc", 0)).toBe(0);
    });

    test("finds the start of the logical line the cursor sits on", () => {
        // "ab\ncd\nef" — cursor at 7 (in "ef"), line starts at 6
        expect(lineStart("ab\ncd\nef", 7)).toBe(6);
    });

    test("cursor immediately after a newline is already at the line start", () => {
        expect(lineStart("ab\ncd", 3)).toBe(3);
    });

    test("cursor at the newline itself belongs to the preceding line", () => {
        expect(lineStart("ab\ncd", 2)).toBe(0);
    });

    test("does not treat wrapped visual rows as lines", () => {
        const long = "x".repeat(200);
        expect(lineStart(long, 150)).toBe(0);
    });
});

describe("lineEnd", () => {
    test("returns buffer length on a single-line buffer", () => {
        expect(lineEnd("hello", 2)).toBe(5);
    });

    test("stops at the next newline", () => {
        expect(lineEnd("ab\ncd", 0)).toBe(2);
    });

    test("cursor already at the newline stays put", () => {
        expect(lineEnd("ab\ncd", 2)).toBe(2);
    });

    test("finds the end of the last line", () => {
        expect(lineEnd("ab\ncd", 4)).toBe(5);
    });

    test("handles an empty line between newlines", () => {
        expect(lineEnd("ab\n\ncd", 3)).toBe(3);
    });
});

describe("killToLineEnd", () => {
    test("removes the tail of the current line and keeps the cursor", () => {
        const r = killToLineEnd("hello world", 6);
        expect(r.value).toBe("hello ");
        expect(r.cursor).toBe(6);
        expect(r.killed).toBe("world");
    });

    test("leaves following lines intact", () => {
        const r = killToLineEnd("ab\ncd\nef", 4);
        expect(r.value).toBe("ab\nc\nef");
        expect(r.killed).toBe("d");
    });

    test("kills nothing when already at the end of the line", () => {
        const r = killToLineEnd("ab\ncd", 2);
        expect(r.value).toBe("ab\ncd");
        expect(r.killed).toBe("");
    });
});

describe("killToLineStart", () => {
    test("removes the head of the current line and moves the cursor there", () => {
        const r = killToLineStart("hello world", 6);
        expect(r.value).toBe("world");
        expect(r.cursor).toBe(0);
        expect(r.killed).toBe("hello ");
    });

    test("leaves preceding lines intact", () => {
        const r = killToLineStart("ab\ncdef", 5);
        expect(r.value).toBe("ab\nef");
        expect(r.cursor).toBe(3);
        expect(r.killed).toBe("cd");
    });

    test("kills nothing when already at the start of the line", () => {
        const r = killToLineStart("ab\ncd", 3);
        expect(r.value).toBe("ab\ncd");
        expect(r.cursor).toBe(3);
        expect(r.killed).toBe("");
    });
});

describe("moveVertical", () => {
    // "abcdefghij" at width 4 draws as "abcd" / "efgh" / "ij".
    test("up on a soft-wrapped row moves to the row above, same column", () => {
        expect(moveVertical("abcdefghij", 6, 4, "up")).toBe(2);
    });

    test("down moves to the row below, clamped to its length", () => {
        expect(moveVertical("abcdefghij", 7, 4, "down")).toBe(10);
    });

    test("the first row going up and the last going down are history's", () => {
        expect(moveVertical("abcdefghij", 2, 4, "up")).toBeNull();
        expect(moveVertical("abcdefghij", 9, 4, "down")).toBeNull();
        expect(moveVertical("short", 3, 40, "up")).toBeNull();
    });

    test("real newlines move the same way", () => {
        expect(moveVertical("one\ntwo", 6, 40, "up")).toBe(2);
        expect(moveVertical("one\ntwo", 1, 40, "down")).toBe(5);
    });

    test("a column past a shorter line lands at its end", () => {
        expect(moveVertical("a\nlonger", 7, 40, "up")).toBe(1);
    });

    // The end of a row a line wraps out of is the next row's start, which the
    // input draws on the row below — so the cursor stops one short.
    test("moving onto a wrapped row never lands on the row below it", () => {
        expect(moveVertical("abcdefghij", 10, 4, "up")).toBe(6);
        expect(moveVertical("abcdefghijkl\nxyzw", 12, 4, "up")).toBe(7);
    });

    test("a line that exactly fills its row keeps its end position", () => {
        expect(moveVertical("abcdefgh\nxyzw", 13, 4, "up")).toBe(8);
    });
});

describe("buildVisualRows", () => {
    test("splits on newlines", () => {
        const rows = buildVisualRows("a\nb\nc", 10);
        expect(rows.length).toBe(3);
        expect(rows[0]!.text).toBe("a");
        expect(rows[1]!.text).toBe("b");
        expect(rows[2]!.text).toBe("c");
    });

    test("preserves empty rows for blank lines", () => {
        const rows = buildVisualRows("a\n\nb", 10);
        expect(rows.length).toBe(3);
        expect(rows[1]!.text).toBe("");
    });

    test("wraps long lines at width boundary", () => {
        const rows = buildVisualRows("abcdefghij", 3);
        // 10 chars, width 3 → 4 rows: "abc", "def", "ghi", "j"
        expect(rows.length).toBe(4);
        expect(rows[0]!.text).toBe("abc");
        expect(rows[1]!.text).toBe("def");
        expect(rows[2]!.text).toBe("ghi");
        expect(rows[3]!.text).toBe("j");
    });

    test("tracks startInValue offsets", () => {
        const rows = buildVisualRows("abc\ndef", 2);
        // "abc" is 3 chars, wraps at 2 → rows: "ab" (start=0), "c" (start=2)
        // then newline at offset 3, "def" at offset 4: "de" (start=4), "f" (start=6)
        expect(rows[0]!.startInValue).toBe(0);
        expect(rows[1]!.startInValue).toBe(2);
        expect(rows[2]!.startInValue).toBe(4);
        expect(rows[3]!.startInValue).toBe(6);
    });

    test("returns a single empty row for empty string", () => {
        const rows = buildVisualRows("", 10);
        expect(rows.length).toBe(1);
        expect(rows[0]!.text).toBe("");
        expect(rows[0]!.startInValue).toBe(0);
    });

    test("clamps width to at least 1", () => {
        const rows = buildVisualRows("ab", 0);
        // width 0 becomes 1, so each char on its own row
        expect(rows.length).toBe(2);
        expect(rows[0]!.text).toBe("a");
        expect(rows[1]!.text).toBe("b");
    });
});

describe("findCursorRow", () => {
    test("finds the row containing the cursor offset", () => {
        const rows = buildVisualRows("abc\ndef", 2);
        // rows: "ab" (0-1), "c" (2), "de" (4-5), "f" (6)
        expect(findCursorRow(rows, 0)).toBe(0);
        expect(findCursorRow(rows, 1)).toBe(0);
        expect(findCursorRow(rows, 2)).toBe(1);
        expect(findCursorRow(rows, 3)).toBe(1);
        expect(findCursorRow(rows, 4)).toBe(2);
        expect(findCursorRow(rows, 6)).toBe(3);
    });

    test("returns 0 for empty rows array (should not happen in practice)", () => {
        expect(findCursorRow([], 0)).toBe(0);
    });

    test("cursor beyond last row returns last row", () => {
        const rows = buildVisualRows("hello", 10);
        expect(findCursorRow(rows, 100)).toBe(0);
    });
});

describe("caretCell", () => {
    test("the column is the text before the cursor on its visual row", () => {
        expect(caretCell("", 0, 20)).toEqual({ x: 0, y: 0 });
        expect(caretCell("hello", 5, 20)).toEqual({ x: 5, y: 0 });
        expect(caretCell("ab\ncd", 4, 20)).toEqual({ x: 1, y: 1 });
        expect(caretCell("abcdefghij", 7, 4)).toEqual({ x: 3, y: 1 });
    });

    test("wide characters count their cells", () => {
        expect(caretCell("日本x", 2, 20)).toEqual({ x: 4, y: 0 });
    });

    test("a long draft counts from its first shown row, under the ↑ line", () => {
        const value = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
        const cursor = value.indexOf("line 20") + 2;
        expect(caretCell(value, cursor, 40)).toEqual({ x: 2, y: 6 });
    });
});
