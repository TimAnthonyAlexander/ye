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

// Braille Patterns (U+2800–U+28FF) are Neutral throughout.
const eastAsianWidth = (cp: number): "N" | "Na" | "A" | "W" | undefined =>
    cp >= 0x2800 && cp <= 0x28ff ? "N" : EAST_ASIAN_WIDTH.get(cp);

const isOneColumn = (glyph: string): boolean => {
    const points = [...glyph];
    if (points.length !== 1) return false;
    const width = eastAsianWidth(glyph.codePointAt(0)!);
    return (width === "N" || width === "Na") && !/\p{Extended_Pictographic}/u.test(glyph);
};

describe("spinner FRAMES", () => {
    test.each([...new Set(FRAMES)])("%s is one column everywhere", (glyph) => {
        expect(isOneColumn(glyph)).toBe(true);
    });

    test("the width check rejects the known traps", () => {
        for (const glyph of ["·", "✽", "✳", "✨", "✢️"]) expect(isOneColumn(glyph)).toBe(false);
    });

    test("cycles with no repeated frame", () => {
        expect(new Set(FRAMES).size).toBe(FRAMES.length);
    });
});
