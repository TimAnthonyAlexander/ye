import { describe, expect, test } from "bun:test";
import type { Event } from "../pipeline/events.ts";
import { GenerationSpeed } from "./genSpeed.ts";

const usage = (outputTokens: number): Event => ({
    type: "model.usage",
    provider: "anthropic",
    model: "claude-opus-5-5",
    usage: { inputTokens: 100, outputTokens },
});
const text: Event = { type: "model.text", delta: "x" };
const start: Event = { type: "turn.start", turnIndex: 0 };

describe("GenerationSpeed", () => {
    test("times each call from its first token to its usage", () => {
        const s = new GenerationSpeed();
        s.observe(start, 0);
        s.observe(text, 5_000);
        s.observe(text, 6_000);
        s.observe(usage(200), 7_000);
        expect(s.perSecond()).toBe(100);
    });

    test("leaves time between calls out, so tool runs do not slow it", () => {
        const s = new GenerationSpeed();
        s.observe(start, 0);
        s.observe(text, 1_000);
        s.observe(usage(100), 2_000);
        s.observe(start, 60_000);
        s.observe(text, 61_000);
        s.observe(usage(300), 64_000);
        expect(s.perSecond()).toBe(100);
    });

    test("skips a call that arrived whole", () => {
        const s = new GenerationSpeed();
        s.observe(start, 0);
        s.observe(text, 1_000);
        s.observe(usage(5_000), 1_010);
        s.observe(start, 2_000);
        s.observe(text, 3_000);
        s.observe(usage(80), 5_000);
        expect(s.perSecond()).toBe(40);
    });

    test("says nothing about under a second of generation", () => {
        const s = new GenerationSpeed();
        s.observe(start, 0);
        s.observe(text, 1_000);
        s.observe(usage(50), 1_600);
        expect(s.perSecond()).toBeNull();
    });

    test("a usage with no streamed token before it counts nothing", () => {
        const s = new GenerationSpeed();
        s.observe(start, 0);
        s.observe(usage(500), 3_000);
        expect(s.perSecond()).toBeNull();
    });
});
