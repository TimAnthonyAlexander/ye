import { describe, expect, test } from "bun:test";
import { modelFor, type Engine } from "./catalogue.ts";
import { clock, formatTranscript, parseSegment, transcribeCommand } from "./transcribe.ts";

const engine: Engine = { archive: "sherpa-onnx-test", url: "", sizeMb: 1 };

describe("parseSegment", () => {
    test("reads a phrase line, terminal line ending included", () => {
        expect(parseSegment("6.246 -- 11.552: And here comes the second sentence.\r")).toEqual({
            start: 6.246,
            end: 11.552,
            text: "And here comes the second sentence.",
        });
    });

    test("skips log lines and empty phrases", () => {
        expect(parseSegment("Elapsed seconds: 0.266 s")).toBeNull();
        expect(parseSegment("1.000 -- 2.000: ")).toBeNull();
        expect(parseSegment("Real time factor (RTF): 0.266 / 11.559 = 0.023")).toBeNull();
    });
});

describe("clock", () => {
    test("minutes, then hours", () => {
        expect(clock(0)).toBe("0:00");
        expect(clock(6.9)).toBe("0:06");
        expect(clock(754)).toBe("12:34");
        expect(clock(3725)).toBe("1:02:05");
    });
});

describe("formatTranscript", () => {
    const segments = [
        { start: 0.07, end: 4.1, text: "Hello there." },
        { start: 66, end: 70, text: "Later on." },
    ];

    test("one phrase per line with its start time", () => {
        expect(formatTranscript(segments, true)).toBe("[0:00] Hello there.\n[1:06] Later on.");
    });

    test("plain text without timestamps", () => {
        expect(formatTranscript(segments, false)).toBe("Hello there.\nLater on.");
    });
});

describe("transcribeCommand", () => {
    test("passes the language to Whisper only", () => {
        const whisper = transcribeCommand(engine, modelFor("whisper-turbo")!, "/a.wav", "ja", "/r");
        expect(whisper).toContain("--whisper-language=ja");
        expect(whisper[0]).toBe("/r/engine/sherpa-onnx-test/bin/sherpa-onnx-vad-with-offline-asr");
        expect(whisper).toContain("--silero-vad-model=/r/vad/silero_vad.onnx");
        expect(whisper.at(-1)).toBe("/a.wav");

        const parakeet = transcribeCommand(engine, modelFor("parakeet")!, "/a.wav", "ja", "/r");
        expect(parakeet.some((arg) => arg.startsWith("--whisper-language"))).toBe(false);
    });
});
