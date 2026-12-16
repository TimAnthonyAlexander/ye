import { describe, expect, test } from "bun:test";
import { detectColorDepth, paletteFor } from "./theme.ts";

describe("detectColorDepth", () => {
    test.each([
        [{ COLORTERM: "truecolor" }, "truecolor"],
        [{ COLORTERM: "24bit" }, "truecolor"],
        [{ COLORTERM: "TrueColor" }, "truecolor"],
        [{ COLORTERM: "" }, "ansi16"],
        [{ COLORTERM: "yes" }, "ansi16"],
        [{}, "ansi16"],
        [{ NO_COLOR: "1", COLORTERM: "truecolor" }, "none"],
        [{ NO_COLOR: "0" }, "none"],
        [{ NO_COLOR: "" }, "ansi16"],
    ] as const)("%j → %s", (env, expected) => {
        expect(detectColorDepth(env)).toBe(expected);
    });
});

describe("paletteFor", () => {
    test("every palette defines the same roles", () => {
        const roles = Object.keys(paletteFor("truecolor")).sort();
        expect(Object.keys(paletteFor("ansi16")).sort()).toEqual(roles);
        expect(Object.keys(paletteFor("none")).sort()).toEqual(roles);
    });

    test("NO_COLOR leaves no colour at all", () => {
        expect(Object.values(paletteFor("none")).every((c) => c === undefined)).toBe(true);
    });

    test("the 16-colour palette uses names only", () => {
        for (const c of Object.values(paletteFor("ansi16"))) {
            if (c !== undefined) expect(c).toMatch(/^[a-z]+(Bright)?$/);
        }
    });

    test("the shimmer ends are hex on truecolor so the gradient can interpolate", () => {
        const p = paletteFor("truecolor");
        expect(p.shimmerBase).toMatch(/^#[0-9a-f]{6}$/i);
        expect(p.shimmerPeak).toMatch(/^#[0-9a-f]{6}$/i);
    });
});
