import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareAudio, wavSeconds } from "./audioFile.ts";

const wavHeader = (sampleRate: number, channels: number, dataBytes: number): Uint8Array => {
    const bytes = new Uint8Array(44);
    const view = new DataView(bytes.buffer);
    const put = (at: number, s: string): void => {
        for (let i = 0; i < 4; i += 1) bytes[at + i] = s.charCodeAt(i);
    };
    put(0, "RIFF");
    view.setUint32(4, 36 + dataBytes, true);
    put(8, "WAVE");
    put(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    put(36, "data");
    view.setUint32(40, dataBytes, true);
    return bytes;
};

const dir = mkdtempSync(join(tmpdir(), "ye-audiofile-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("wavSeconds", () => {
    test("reads the length from the header", () => {
        expect(wavSeconds(wavHeader(16000, 1, 32000 * 3))).toBe(3);
        expect(wavSeconds(wavHeader(44100, 2, 44100 * 4))).toBe(1);
    });

    test("null for anything that is not a WAV", () => {
        expect(wavSeconds(new TextEncoder().encode("ID3 not a wav at all"))).toBeNull();
        expect(wavSeconds(new Uint8Array(4))).toBeNull();
    });
});

describe("prepareAudio without ffmpeg", () => {
    const signal = new AbortController().signal;

    test("reads a WAV as it is", async () => {
        const path = join(dir, "a.wav");
        writeFileSync(path, wavHeader(16000, 1, 64000));
        const audio = await prepareAudio(path, signal, null);
        expect(audio).toMatchObject({ wav: path, seconds: 2 });
    });

    test("anything else asks for ffmpeg", async () => {
        const audio = await prepareAudio(join(dir, "talk.mp4"), signal, null);
        expect("error" in audio && audio.error).toContain("needs ffmpeg");
    });
});
