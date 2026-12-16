import { describe, expect, test } from "bun:test";
import { apiEquivalentCostUsd, computeCostUsd, lookupPricing } from "./pricing.ts";

describe("lookupPricing", () => {
    test("anthropic models resolve", () => {
        const p47 = lookupPricing("anthropic", "claude-opus-4-7");
        expect(p47?.input).toBe(5.0);
        expect(p47?.output).toBe(25.0);

        const p48 = lookupPricing("anthropic", "claude-opus-4-8");
        expect(p48?.input).toBe(5.0);
        expect(p48?.output).toBe(25.0);
    });

    test("openai models resolve", () => {
        const p = lookupPricing("openai", "gpt-5.5");
        expect(p?.input).toBe(5.0);
        expect(p?.output).toBe(30.0);
    });

    test("new Claude models resolve with 1.25x cache writes", () => {
        expect(lookupPricing("anthropic", "claude-opus-5-5")).toEqual({
            input: 4.0,
            output: 20.0,
            cacheRead: 0.2,
            cacheWrite: 5.0,
        });
        expect(lookupPricing("anthropic", "claude-sonnet-5")?.input).toBe(2.0);
        expect(lookupPricing("anthropic", "claude-haiku-5-5")?.cacheWrite).toBe(0.125);
    });

    test("gpt-6 models resolve", () => {
        expect(lookupPricing("openai", "gpt-6.2-sol")).toEqual({
            input: 2.0,
            output: 10.0,
            cacheRead: 0.1,
        });
        expect(lookupPricing("openai", "gpt-6-luna")?.input).toBe(0.1);
    });

    test("deepseek-v4-pro resolves at the off-peak rate", () => {
        const p = lookupPricing("deepseek", "deepseek-v4-pro");
        expect(p?.input).toBe(0.66);
        expect(p?.output).toBe(1.98);
        expect(p?.cacheRead).toBe(0.022);
    });

    test("deepseek-flash resolves; the retired v4-flash name keeps its rate", () => {
        const p = lookupPricing("deepseek", "deepseek-flash");
        expect(p).toEqual({ input: 0.15, output: 0.6, cacheRead: 0.003 });
        expect(lookupPricing("deepseek", "deepseek-v4-flash")).toEqual(p);
    });

    test("legacy deepseek-chat / deepseek-reasoner alias to Flash pricing", () => {
        expect(lookupPricing("deepseek", "deepseek-chat")?.input).toBe(0.15);
        expect(lookupPricing("deepseek", "deepseek-reasoner")?.input).toBe(0.15);
    });

    test("openrouter and unknown providers return undefined (cost from API)", () => {
        expect(lookupPricing("openrouter", "deepseek/deepseek-v4-pro")).toBeUndefined();
        expect(lookupPricing("ollama", "qwen3")).toBeUndefined();
        expect(lookupPricing("unknown", "anything")).toBeUndefined();
    });
});

describe("computeCostUsd", () => {
    test("deepseek V4 Pro: 1M input + 1M output", () => {
        const c = computeCostUsd("deepseek", "deepseek-v4-pro", {
            inputTokens: 1_000_000,
            outputTokens: 1_000_000,
        });
        expect(c).toBeCloseTo(0.66 + 1.98, 6);
    });

    test("deepseek V4 Pro: cache-hit input billed at cacheRead rate", () => {
        const c = computeCostUsd("deepseek", "deepseek-v4-pro", {
            inputTokens: 100_000, // billable miss
            outputTokens: 50_000,
            cacheReadTokens: 900_000,
        });
        // 100k * 0.66 + 50k * 1.98 + 900k * 0.022, all / 1M
        const expected = (100_000 * 0.66 + 50_000 * 1.98 + 900_000 * 0.022) / 1_000_000;
        expect(c).toBeCloseTo(expected, 6);
    });

    test("openrouter returns undefined (cost comes from API)", () => {
        const c = computeCostUsd("openrouter", "deepseek/deepseek-v4-pro", {
            inputTokens: 1000,
            outputTokens: 1000,
        });
        expect(c).toBeUndefined();
    });
});

describe("apiEquivalentCostUsd", () => {
    const usage = {
        inputTokens: 1_000_000,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
    };

    test("a dario Claude id prices as the API id, [1m] label and all", () => {
        expect(apiEquivalentCostUsd("dario", "claude-opus-5-5", usage)).toBe(4);
        expect(apiEquivalentCostUsd("dario", "claude-opus-5-5[1m]", usage)).toBe(4);
    });

    test("dario cache writes price at the 1-hour rate, 2x input", () => {
        const writes = { ...usage, inputTokens: 0, cacheCreationTokens: 1_000_000 };
        expect(apiEquivalentCostUsd("dario", "claude-opus-5-5", writes)).toBe(8);
        expect(computeCostUsd("anthropic", "claude-opus-5-5", writes)).toBe(5);
    });

    test("a dario ChatGPT id prices as the OpenAI id", () => {
        expect(apiEquivalentCostUsd("dario-openai", "codex:gpt-6.2-sol", usage)).toBe(2);
        expect(apiEquivalentCostUsd("dario-openai", "gpt-6.2-sol", usage)).toBe(2);
    });

    test("metered providers and unknown models have no equivalent", () => {
        expect(apiEquivalentCostUsd("anthropic", "claude-opus-5-5", usage)).toBeUndefined();
        expect(apiEquivalentCostUsd("dario", "claude-unknown", usage)).toBeUndefined();
    });
});
