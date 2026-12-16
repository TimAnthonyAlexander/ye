import { describe, expect, test } from "bun:test";
import { countLineChanges, lineOps } from "./lineOps.ts";

describe("lineOps", () => {
    test("prefix and suffix stay eq around the change", () => {
        expect(lineOps(["a", "b", "c"], ["a", "X", "c"])).toEqual([
            { type: "eq", line: "a" },
            { type: "del", line: "b" },
            { type: "add", line: "X" },
            { type: "eq", line: "c" },
        ]);
    });

    test("identical input is all eq", () => {
        expect(lineOps(["a", "b"], ["a", "b"]).every((op) => op.type === "eq")).toBe(true);
    });
});

describe("countLineChanges", () => {
    test.each([
        ["a\nb\nc", "a\nb\nc", 0, 0],
        ["a\nb\nc", "a\nB\nc\nd", 2, 1],
        ["", "a\nb", 2, 1],
        ["a\nb\nc\nd", "a\nd", 0, 2],
    ] as const)("%j → %j", (oldText, newText, added, removed) => {
        expect(countLineChanges(oldText, newText)).toEqual({ added, removed });
    });

    test("a huge rewrite is counted without the quadratic table", () => {
        const a = Array.from({ length: 5000 }, (_, i) => `a${i}`).join("\n");
        const b = Array.from({ length: 5000 }, (_, i) => `b${i}`).join("\n");
        expect(countLineChanges(a, b)).toEqual({ added: 5000, removed: 5000 });
    });
});
