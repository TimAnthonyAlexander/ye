import { describe, expect, test } from "bun:test";
import { suggestionModelFor } from "./model.ts";

describe("suggestionModelFor", () => {
    test.each([
        ["openrouter", "deepseek/deepseek-v4-flash"],
        ["deepseek", "deepseek-v4-flash"],
        ["anthropic", "claude-haiku-5-5"],
        ["dario", "claude-haiku-5-5"],
        ["openai", "gpt-6-luna"],
    ])("%s → %s whatever the active model is", (provider, model) => {
        expect(suggestionModelFor(provider, "claude-opus-5-5")).toBe(model);
    });

    test("local providers keep the active model", () => {
        expect(suggestionModelFor("ollama", "qwen3:8b")).toBe("qwen3:8b");
        expect(suggestionModelFor("llama", "llama-server")).toBe("llama-server");
    });

    test("a ChatGPT seat with no discovered Luna gets no suggestion model", () => {
        expect(suggestionModelFor("dario-openai", "gpt-6.2-sol")).toBeNull();
    });
});
