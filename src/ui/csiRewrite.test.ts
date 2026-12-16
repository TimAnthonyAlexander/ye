import { describe, expect, test } from "bun:test";
import { transform } from "./csiRewrite.ts";

describe("transform", () => {
    test("kitty Shift+Tab becomes the legacy back-tab Ink understands", () => {
        expect(transform("\x1b[9;2u")).toBe("\x1b[Z");
    });

    test("modifyOtherKeys Shift+Tab becomes back-tab", () => {
        expect(transform("\x1b[27;2;9~")).toBe("\x1b[Z");
    });

    test("plain Tab stays a Tab in both encodings", () => {
        expect(transform("\x1b[9u")).toBe("\t");
        expect(transform("\x1b[27;1;9~")).toBe("\t");
    });

    test("Ctrl+Backspace still maps to kill-word", () => {
        expect(transform("\x1b[127;5u")).toBe("\x17");
    });
});
