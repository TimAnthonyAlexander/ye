import { describe, expect, test } from "bun:test";
import { dropLeadingBlankLines, splitFinished } from "./streamBlocks.ts";

describe("splitFinished", () => {
    test("nothing is finished inside the first paragraph", () => {
        expect(splitFinished("Here is the plan")).toEqual({ done: "", rest: "Here is the plan" });
        expect(splitFinished("line one\nline two")).toEqual({
            done: "",
            rest: "line one\nline two",
        });
    });

    test("a blank line finishes everything above it", () => {
        expect(splitFinished("First paragraph.\n\nSecond, still stre")).toEqual({
            done: "First paragraph.",
            rest: "Second, still stre",
        });
    });

    test("splits at the last blank line", () => {
        expect(splitFinished("a\n\nb\n\nc")).toEqual({ done: "a\n\nb", rest: "c" });
    });

    test("the blank line counts once its newline has arrived", () => {
        expect(splitFinished("a\n\n")).toEqual({ done: "a", rest: "" });
        expect(splitFinished("a\n")).toEqual({ done: "", rest: "a\n" });
    });

    test("several blank lines collapse into one boundary", () => {
        expect(splitFinished("a\n\n\n\nb")).toEqual({ done: "a", rest: "b" });
    });

    test("leading blank lines are not a boundary", () => {
        expect(splitFinished("\n\nb")).toEqual({ done: "", rest: "\n\nb" });
    });

    test("never splits inside a fenced code block", () => {
        const open = "Intro.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n";
        expect(splitFinished(open)).toEqual({
            done: "Intro.",
            rest: "```ts\nconst a = 1;\n\nconst b = 2;\n",
        });
        const closed = "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter";
        expect(splitFinished(closed)).toEqual({
            done: "```ts\nconst a = 1;\n\nconst b = 2;\n```",
            rest: "After",
        });
    });

    test("tilde fences count too", () => {
        expect(splitFinished("~~~\nx\n\ny\n")).toEqual({ done: "", rest: "~~~\nx\n\ny\n" });
    });

    test("a whitespace-only line is a blank line", () => {
        expect(splitFinished("a\n  \nb")).toEqual({ done: "a", rest: "b" });
    });
});

describe("dropLeadingBlankLines", () => {
    test("keeps the indentation of the first real line", () => {
        expect(dropLeadingBlankLines("\n \n  indented")).toBe("  indented");
        expect(dropLeadingBlankLines("text")).toBe("text");
    });
});
