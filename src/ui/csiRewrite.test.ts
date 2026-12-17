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

    test("Option+Backspace deletes the word before the cursor in every encoding", () => {
        expect(transform("\x1b[127;3u")).toBe("\x17");
        expect(transform("\x1b[27;3;127~")).toBe("\x17");
        expect(transform("\x1b\x7f")).toBe("\x17");
    });

    test("Shift+Enter and Option+Enter become a newline in every encoding", () => {
        expect(transform("\x1b[13;2u")).toBe("\n");
        expect(transform("\x1b[13;3u")).toBe("\n");
        expect(transform("\x1b[27;2;13~")).toBe("\n");
        expect(transform("\x1b\r")).toBe("\n");
    });

    test("plain Enter still sends", () => {
        expect(transform("\x1b[13u")).toBe("\r");
        expect(transform("\x1b[27;1;13~")).toBe("\r");
    });

    test("Ctrl+Backspace still maps to kill-word", () => {
        expect(transform("\x1b[127;5u")).toBe("\x17");
    });

    test("Ctrl+digit has no control code and is dropped instead of throwing", () => {
        expect(transform("\x1b[48;5u")).toBe("");
        expect(transform("\x1b[57;5u")).toBe("");
        expect(transform("\x1b[27;5;48~")).toBe("");
    });

    test("Ctrl+letter maps to its control code with or without Shift", () => {
        expect(transform("\x1b[111;5u")).toBe("\x0f");
        expect(transform("\x1b[97;6u")).toBe("\x01");
        expect(transform("\x1b[27;5;111~")).toBe("\x0f");
    });
});
