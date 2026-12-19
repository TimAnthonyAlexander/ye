import { describe, expect, test } from "bun:test";
import type { ToolContext } from "../types.ts";
import { MAX_SPEAK_CHARS, SpeakTool, playCommand } from "./index.ts";

const ctx = {
    cwd: "/tmp",
    signal: new AbortController().signal,
    config: {},
    log: () => {},
} as unknown as ToolContext;

const error = async (args: Record<string, unknown>): Promise<string> => {
    const result = await SpeakTool.execute(args as never, ctx);
    return result.ok ? "" : result.error;
};

describe("Speak argument checks", () => {
    test("needs an audio extension", async () => {
        expect(await error({ text: "hi", path: "out.txt" })).toContain("must end in one of");
    });

    test("refuses a language the model does not speak", async () => {
        expect(await error({ text: "hi", path: "/tmp/x.wav", language: "zh" })).toContain(
            'language "zh"',
        );
    });

    test("speed stays in range", async () => {
        expect(await error({ text: "hi", path: "/tmp/x.wav", speed: 3 })).toContain("speed");
    });

    test("caps the text", async () => {
        expect(
            await error({ text: "a".repeat(MAX_SPEAK_CHARS + 1), path: "/tmp/x.wav" }),
        ).toContain("limit");
    });

    test("empty text", async () => {
        expect(await error({ text: "  ", path: "/tmp/x.wav" })).toBe("text is empty");
    });
});

describe("playCommand", () => {
    test("afplay on macOS, paplay or ffplay on Linux", () => {
        expect(playCommand("/a b/x.mp3", "darwin")).toBe('afplay "/a b/x.mp3"');
        expect(playCommand("/x.wav", "linux")).toBe('paplay "/x.wav"');
        expect(playCommand("/x.mp3", "linux")).toBe(
            'ffplay -nodisp -autoexit -loglevel error "/x.mp3"',
        );
        expect(playCommand('/a"$b.wav', "darwin")).toBe('afplay "/a\\"\\$b.wav"');
    });
});
