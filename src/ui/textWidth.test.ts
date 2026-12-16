import { describe, expect, test } from "bun:test";
import { cellWidth, cutEnd, cutMiddle, padCells, takeCells } from "./textWidth.ts";

const hasLoneSurrogate = (s: string): boolean => /[\ud800-\udfff]/u.test(s);

describe("cutEnd / cutMiddle", () => {
    test.each([
        ["abcdef", 10, "abcdef", "abcdef"],
        ["abcdef", 6, "abcdef", "abcdef"],
        ["abcdefghij", 5, "abcd…", "ab…ij"],
        ["abcdefghij", 1, "…", "…"],
        ["abcdefghij", 0, "", ""],
        ["日本語のテスト", 7, "日本語…", "日…スト"],
        ["日本語のテスト", 6, "日本…", "日…ト"],
    ] as const)("%j at %d", (s, w, end, middle) => {
        expect(cutEnd(s, w)).toBe(end);
        expect(cutMiddle(s, w)).toBe(middle);
        expect(cellWidth(cutEnd(s, w))).toBeLessThanOrEqual(w);
        expect(cellWidth(cutMiddle(s, w))).toBeLessThanOrEqual(w);
    });

    test("never splits a surrogate pair", () => {
        for (let w = 1; w <= 8; w++) {
            expect(hasLoneSurrogate(cutEnd("a😀😀😀", w))).toBe(false);
            expect(hasLoneSurrogate(cutMiddle("a😀😀😀b", w))).toBe(false);
        }
        expect(cutEnd("a😀😀😀", 3)).toBe("a…");
        expect(cutEnd("a😀😀😀", 4)).toBe("a😀…");
    });

    test("keeps a combining sequence whole", () => {
        expect(cutEnd("éééé", 3)).toBe("éé…");
    });
});

describe("takeCells / padCells", () => {
    test("takes whole graphemes up to the width", () => {
        expect(takeCells("日本語", 5)).toBe("日本");
        expect(takeCells("ab", 5)).toBe("ab");
    });
    test("pads to cells, not code units", () => {
        expect(padCells("日本", 6)).toBe("日本  ");
        expect(padCells("abc", 2)).toBe("abc");
    });
});
