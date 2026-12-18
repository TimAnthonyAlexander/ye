import { describe, expect, test } from "bun:test";
import { FrameParser } from "./frames.ts";

const HEADER = "=== Speech Recognition with Next-gen Kaldi ===";
const DASHES = "------------------------------";

const feed = (parser: FrameParser, lines: readonly string[]) =>
    lines.map((line) => parser.line(line)).filter((frame) => frame !== null);

describe("FrameParser", () => {
    test("a frame with a phrase in progress ends at its Recognizing line", () => {
        const parser = new FrameParser();
        const frames = feed(parser, [
            "Started. Please speak",
            `\x1b[H\x1b[2J${HEADER}`,
            DASHES,
            "[2026-12-18 14:52:15] 1. Ask not what your country can do for you.",
            DASHES,
            "Recognizing: Alles hat ein Ende",
        ]);
        expect(frames).toEqual([
            {
                sentences: ["Ask not what your country can do for you."],
                partial: "Alles hat ein Ende",
            },
        ]);
    });

    test("a frame that closes the phrase ends when the lines stop", () => {
        const parser = new FrameParser();
        expect(feed(parser, [HEADER, DASHES, "[x] 1. One.", "[x] 2. Two two.", DASHES])).toEqual(
            [],
        );
        expect(parser.flush()).toEqual({ sentences: ["One.", "Two two."], partial: "" });
        expect(parser.flush()).toBeNull();
    });

    test("lines outside a frame are ignored", () => {
        const parser = new FrameParser();
        expect(feed(parser, ["sh: clear: command not found", "Recognizing: stray"])).toEqual([]);
        expect(parser.flush()).toBeNull();
    });
});
