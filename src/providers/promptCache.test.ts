import { describe, expect, test } from "bun:test";
import { isClaudeRoute, promptCacheTtlMs } from "./promptCache.ts";

describe("promptCache", () => {
    test("Claude routes: anthropic, dario, and anthropic/* on OpenRouter", () => {
        expect(isClaudeRoute("anthropic", "claude-opus-5-5")).toBe(true);
        expect(isClaudeRoute("dario", "claude-opus-5-5[1m]")).toBe(true);
        expect(isClaudeRoute("openrouter", "anthropic/claude-opus-5.5")).toBe(true);
        expect(isClaudeRoute("openrouter", "~google/gemini-flash-latest")).toBe(false);
        expect(isClaudeRoute("openai", "gpt-6.2-sol")).toBe(false);
        expect(isClaudeRoute("dario-openai", "gpt-6.2-sol")).toBe(false);
    });

    test("cache lives 1h on dario, 5m on other Claude routes, unknown elsewhere", () => {
        expect(promptCacheTtlMs("dario", "claude-opus-5-5")).toBe(60 * 60_000);
        expect(promptCacheTtlMs("anthropic", "claude-opus-5-5")).toBe(5 * 60_000);
        expect(promptCacheTtlMs("openrouter", "anthropic/claude-opus-5.5")).toBe(5 * 60_000);
        expect(promptCacheTtlMs("deepseek", "deepseek-flash")).toBeNull();
    });
});
