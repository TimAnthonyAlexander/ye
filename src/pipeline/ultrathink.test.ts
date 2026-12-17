import { describe, expect, test } from "bun:test";
import type { Config } from "../config/index.ts";
import { raiseEffort, resolveEffort } from "./routing.ts";
import type { SessionState } from "./state.ts";
import { rowSegments } from "../components/ultrathinkText.tsx";
import { hasUltrathink, ultrathinkSpans } from "./ultrathink.ts";

describe("ultrathinkSpans", () => {
    test("offsets point into the prompt as typed, past blanked code spans", () => {
        const prompt = "`ultrathink` then ultrathink";
        expect(ultrathinkSpans(prompt)).toEqual([[18, 28]]);
    });
});

describe("rowSegments", () => {
    test("each keyword letter is its own run; the rest merges", () => {
        const segs = rowSegments("go ultrathink", 0, null, [[3, 13]]);
        expect(segs[0]).toEqual({ text: "go ", cursor: false, letter: null });
        expect(segs.slice(1).map((s) => s.letter)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    test("the cursor past the end is its own blank cell", () => {
        const segs = rowSegments("ultrathink", 0, 10, [[0, 10]]);
        expect(segs[segs.length - 1]).toEqual({ text: " ", cursor: true, letter: null });
    });

    test("letters keep their place on a wrapped row", () => {
        const segs = rowSegments("think x", 5, null, [[0, 10]]);
        expect(segs[0]).toEqual({ text: "t", cursor: false, letter: 5 });
    });
});

describe("hasUltrathink", () => {
    test.each([
        "ultrathink about the cache layout",
        "Why does this leak? Ultrathink.",
        "please ULTRATHINK",
        "don't rush, ultrathink it's tricky",
    ])("counts in %p", (prompt) => {
        expect(hasUltrathink(prompt)).toBe(true);
    });

    test.each([
        "what does `ultrathink` do in Claude Code",
        'grep for "ultrathink" in the docs',
        "/btw ultrathink",
        "!echo ultrathink",
        "open src/pipeline/ultrathink.ts",
        "ultrathinking is a word",
        "no keyword here",
    ])("does not count in %p", (prompt) => {
        expect(hasUltrathink(prompt)).toBe(false);
    });
});

describe("resolveEffort", () => {
    const config = (effort?: string): Config =>
        ({ defaultModel: { provider: "anthropic", model: "m", effort } }) as unknown as Config;
    const state = (extra: Partial<SessionState> = {}): SessionState => extra as SessionState;

    test("ultrathink raises to xhigh, never lowers", () => {
        expect(raiseEffort(undefined, "xhigh")).toBe("xhigh");
        expect(raiseEffort("medium", "xhigh")).toBe("xhigh");
        expect(raiseEffort("max", "xhigh")).toBe("max");
        expect(raiseEffort("high", undefined)).toBe("high");
    });

    test("session level beats the saved default; an agent's own level beats both", () => {
        expect(resolveEffort(config("low"), state())).toBe("low");
        expect(resolveEffort(config("low"), state({ sessionEffort: "max" }))).toBe("max");
        expect(resolveEffort(config("low"), state({ promptEffort: "xhigh" }))).toBe("xhigh");
        expect(
            resolveEffort(
                config("low"),
                state({ effortOverride: "medium", promptEffort: "xhigh" }),
            ),
        ).toBe("medium");
        expect(resolveEffort(config(), state())).toBeUndefined();
    });
});
