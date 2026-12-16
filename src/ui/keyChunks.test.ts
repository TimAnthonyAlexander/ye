import { describe, expect, test } from "bun:test";
import { splitKeys, stripControls } from "./keyChunks.ts";
import { transform } from "./csiRewrite.ts";

describe("splitKeys", () => {
    test("held Backspace splits into one DEL per key", () => {
        expect(splitKeys("\x7f\x7f\x7f")).toEqual({ keys: ["\x7f", "\x7f", "\x7f"], rest: "" });
    });

    test("back-to-back CSI u sequences split and each rewrites", () => {
        const { keys, rest } = splitKeys("\x1b[98;3u\x1b[98;3u");
        expect(keys).toEqual(["\x1b[98;3u", "\x1b[98;3u"]);
        expect(rest).toBe("");
        expect(keys.map((k) => transform(k))).toEqual(["\x1bb", "\x1bb"]);
    });

    test("repeated arrows split", () => {
        expect(splitKeys("\x1b[A\x1b[A\x1b[1;3D").keys).toEqual(["\x1b[A", "\x1b[A", "\x1b[1;3D"]);
    });

    test("printable runs stay whole, newlines included", () => {
        expect(splitKeys("hello\nworld").keys).toEqual(["hello\nworld"]);
        expect(splitKeys("ab\x7fcd").keys).toEqual(["ab", "\x7f", "cd"]);
    });

    test("a cut-off sequence is held as rest", () => {
        expect(splitKeys("a\x1b[127;5")).toEqual({ keys: ["a"], rest: "\x1b[127;5" });
        expect(splitKeys("\x1b")).toEqual({ keys: [], rest: "\x1b" });
    });

    test("meta keys and SS3 stay one key", () => {
        expect(splitKeys("\x1b\x7f\x1bOH\x1bb").keys).toEqual(["\x1b\x7f", "\x1bOH", "\x1bb"]);
        expect(splitKeys("\x1b\x1b[A").keys).toEqual(["\x1b\x1b[A"]);
    });

    test("two lone Escapes are two keys", () => {
        expect(splitKeys("\x1b\x1bx").keys).toEqual(["\x1b", "\x1bx"]);
    });
});

describe("stripControls", () => {
    test("drops escape sequences and control bytes, keeps text and whitespace", () => {
        expect(stripControls("[98;3u\x1b[98;3u")).toBe("[98;3u");
        expect(stripControls("\x7f\x7fa\tb\nc\r")).toBe("a\tb\nc\r");
        expect(stripControls("x\x1bby")).toBe("xy");
    });
});
