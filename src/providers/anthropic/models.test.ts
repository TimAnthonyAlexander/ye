import { describe, expect, test } from "bun:test";
import { parseClaudeVersion, rejectsSampling, webSearchToolType } from "./models.ts";

describe("parseClaudeVersion", () => {
    test("reads family, major and minor; ignores dates and dario labels", () => {
        expect(parseClaudeVersion("claude-opus-5-5")).toEqual({
            family: "opus",
            major: 5,
            minor: 5,
        });
        expect(parseClaudeVersion("claude-opus-5[1m]")).toEqual({
            family: "opus",
            major: 5,
            minor: 0,
        });
        expect(parseClaudeVersion("claude-opus-4-20250514")?.minor).toBe(0);
        expect(parseClaudeVersion("claude-haiku-4-5-20251001")?.minor).toBe(5);
        expect(parseClaudeVersion("gpt-5")).toBeNull();
    });
});

describe("rejectsSampling", () => {
    test("every 5.x model, Fable and Opus 4.7+ reject sampling", () => {
        for (const model of [
            "claude-opus-5-5",
            "claude-sonnet-5-5",
            "claude-haiku-5-5",
            "claude-fable-5-1",
            "claude-fable-5-2",
            "claude-opus-5",
            "claude-sonnet-5",
            "claude-opus-4-8",
            "claude-opus-4-7",
            "claude-opus-6",
        ]) {
            expect(rejectsSampling(model)).toBe(true);
        }
    });

    test("the 4.6 line and Haiku 4.5 still accept it", () => {
        expect(rejectsSampling("claude-sonnet-4-6")).toBe(false);
        expect(rejectsSampling("claude-opus-4-6")).toBe(false);
        expect(rejectsSampling("claude-haiku-4-5")).toBe(false);
    });
});

describe("webSearchToolType", () => {
    test("Claude 4.6+ gets the dynamic-filtering tool, older models the basic one", () => {
        expect(webSearchToolType("claude-opus-5-5")).toBe("web_search_20260318");
        expect(webSearchToolType("claude-sonnet-4-6")).toBe("web_search_20260318");
        expect(webSearchToolType("claude-fable-5")).toBe("web_search_20260318");
        expect(webSearchToolType("claude-haiku-4-5")).toBe("web_search_20250305");
    });
});
