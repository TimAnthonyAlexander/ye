import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineFor, modelDir, modelFor, VOICE_MODELS } from "./catalogue.ts";
import { isModelInstalled, parseTranscript } from "./install.ts";

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("engineFor", () => {
    test("macOS and Linux get an archive, Windows none", () => {
        expect(engineFor("darwin", "arm64")?.archive).toBe(
            "sherpa-onnx-v2.0.4-osx-arm64-shared-no-tts",
        );
        expect(engineFor("linux", "arm64")?.url).toEndWith("linux-aarch64-shared-cpu.tar.bz2");
        expect(engineFor("win32", "x64")).toBeNull();
    });
});

describe("parseTranscript", () => {
    test("reads the text of each result line", () => {
        const out = [
            '{"lang": "", "text": " Hello there.", "tokens": []}',
            '{"lang": "de", "text": "Alles gut.", "tokens": []}',
        ].join("\n");
        expect(parseTranscript(out)).toBe("Hello there. Alles gut.");
    });

    test("nothing heard is empty", () => {
        expect(parseTranscript('{"text": ""}\n')).toBe("");
        expect(parseTranscript("no json here")).toBe("");
    });
});

describe("isModelInstalled", () => {
    test("needs every model file", () => {
        const root = mkdtempSync(join(tmpdir(), "ye-stt-"));
        dirs.push(root);
        const model = modelFor("moonshine")!;
        const dir = modelDir(model, root);
        mkdirSync(dir, { recursive: true });
        expect(isModelInstalled(model, root)).toBe(false);
        for (const file of model.files) writeFileSync(join(dir, file), "");
        expect(isModelInstalled(model, root)).toBe(true);
    });

    test("the three models have distinct ids and archives", () => {
        expect(new Set(VOICE_MODELS.map((m) => m.id)).size).toBe(VOICE_MODELS.length);
        expect(new Set(VOICE_MODELS.map((m) => m.archive)).size).toBe(VOICE_MODELS.length);
    });
});
