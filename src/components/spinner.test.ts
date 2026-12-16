import { describe, expect, test } from "bun:test";
import { FRAMES } from "./spinner.ts";

// East_Asian_Width for the star dingbats and their usual neighbours, copied by
// hand from Unicode's EastAsianWidth.txt (there is no wcwidth dependency).
// N = Neutral, A = Ambiguous. A glyph missing from this table fails the test:
// add its real value before using it.
const EAST_ASIAN_WIDTH: ReadonlyMap<number, "N" | "Na" | "A" | "W"> = new Map([
    [0x00b7, "A"], // · MIDDLE DOT
    [0x2722, "N"], // ✢
    [0x2723, "N"], // ✣
    [0x2724, "N"], // ✤
    [0x2725, "N"], // ✥
    [0x2726, "N"], // ✦
    [0x2727, "N"], // ✧
    [0x2728, "W"], // ✨ SPARKLES
    [0x2731, "N"], // ✱
    [0x2732, "N"], // ✲
    [0x2733, "N"], // ✳ (but emoji: see below)
    [0x2736, "N"], // ✶
    [0x2737, "N"], // ✷
    [0x2738, "N"], // ✸
    [0x273b, "N"], // ✻
    [0x273c, "N"], // ✼
    [0x273d, "A"], // ✽
]);

const isOneColumn = (glyph: string): boolean => {
    const points = [...glyph];
    if (points.length !== 1) return false;
    const width = EAST_ASIAN_WIDTH.get(glyph.codePointAt(0)!);
    return (width === "N" || width === "Na") && !/\p{Extended_Pictographic}/u.test(glyph);
};

describe("spinner FRAMES", () => {
    test.each([...new Set(FRAMES)])("%s is one column everywhere", (glyph) => {
        expect(isOneColumn(glyph)).toBe(true);
    });

    test("the width check rejects the known traps", () => {
        for (const glyph of ["·", "✽", "✳", "✨", "✢️"]) expect(isOneColumn(glyph)).toBe(false);
    });

    test("cycles as a ping-pong with no repeated or snapping frame", () => {
        const n = FRAMES.length;
        for (let i = 0; i < n; i++) expect(FRAMES[i]).not.toBe(FRAMES[(i + 1) % n]);
        for (let i = 1; i < n; i++) expect(FRAMES[i]).toBe(FRAMES[n - i]);
    });
});
