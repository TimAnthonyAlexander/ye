import { describe, expect, test } from "bun:test";
import { paletteFor } from "../ui/theme.ts";
import { mixHex, shimmerHead, shimmerIntensity, shimmerRuns } from "./shimmer.ts";
import { SHIMMER_RADIUS, WAVE_STEP_MS } from "./spinner.ts";

const TRUE = paletteFor("truecolor");
const ANSI = paletteFor("ansi16");
const NONE = paletteFor("none");

describe("shimmerHead", () => {
    test("bounces between both ends at one cell per step", () => {
        const heads = Array.from({ length: 9 }, (_, i) => shimmerHead(i * WAVE_STEP_MS, 5));
        expect(heads).toEqual([0, 1, 2, 3, 4, 3, 2, 1, 0]);
    });

    test("moves smoothly between steps", () => {
        expect(shimmerHead(WAVE_STEP_MS / 2, 5)).toBeCloseTo(0.5);
    });

    test("a one-character verb stays put", () => {
        expect(shimmerHead(12_345, 1)).toBe(0);
    });
});

describe("shimmerIntensity", () => {
    test("peaks at the head and falls to zero at the band edge", () => {
        expect(shimmerIntensity(0)).toBe(1);
        expect(shimmerIntensity(SHIMMER_RADIUS)).toBe(0);
        expect(shimmerIntensity(SHIMMER_RADIUS + 4)).toBe(0);
        expect(shimmerIntensity(1)).toBeGreaterThan(shimmerIntensity(2));
        expect(shimmerIntensity(-1)).toBe(shimmerIntensity(1));
    });
});

describe("mixHex", () => {
    test.each([
        ["#000000", "#ffffff", 0, "#000000"],
        ["#000000", "#ffffff", 1, "#ffffff"],
        ["#000000", "#ffffff", 0.5, "#808080"],
        ["#102030", "#102030", 0.3, "#102030"],
    ])("%s → %s at %p", (a, b, t, expected) => {
        expect(mixHex(a, b, t)).toBe(expected);
    });
});

describe("shimmerRuns", () => {
    const text = "Pondering…";

    test("runs always spell the whole verb", () => {
        for (const depth of ["truecolor", "ansi16", "none"] as const) {
            for (let t = 0; t < 3000; t += 37) {
                const palette = paletteFor(depth);
                expect(
                    shimmerRuns(text, t, depth, palette)
                        .map((r) => r.text)
                        .join(""),
                ).toBe(text);
            }
        }
    });

    test("truecolor peaks at the head and is base colour outside the band", () => {
        const runs = shimmerRuns(text, 0, "truecolor", TRUE);
        expect(runs[0]).toEqual({ text: "P", color: TRUE.shimmerPeak, bold: false, dim: false });
        const last = runs[runs.length - 1]!;
        expect(last.color).toBe(TRUE.shimmerBase);
        expect(last.text.length).toBe(text.length - SHIMMER_RADIUS);
    });

    test("truecolor merges equal cells, so a frame needs few Text nodes", () => {
        for (let t = 0; t < 3000; t += 13) {
            expect(shimmerRuns(text, t, "truecolor", TRUE).length).toBeLessThanOrEqual(
                2 * SHIMMER_RADIUS + 1,
            );
        }
    });

    test("16 colours keep the three steps", () => {
        const runs = shimmerRuns(text, 2 * WAVE_STEP_MS, "ansi16", ANSI);
        expect(runs).toEqual([
            { text: "P", color: "magenta", bold: false, dim: true },
            { text: "o", color: "magenta", bold: false, dim: false },
            { text: "n", color: "magentaBright", bold: true, dim: false },
            { text: "d", color: "magenta", bold: false, dim: false },
            { text: "ering…", color: "magenta", bold: false, dim: true },
        ]);
    });

    test("NO_COLOR still shimmers through bold and dim", () => {
        const runs = shimmerRuns(text, 0, "none", NONE);
        expect(runs[0]).toEqual({ text: "P", color: undefined, bold: true, dim: false });
        expect(runs.every((r) => r.color === undefined)).toBe(true);
    });
});
