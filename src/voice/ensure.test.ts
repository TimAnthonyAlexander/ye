import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ToolQuestion } from "../tools/types.ts";
import {
    SPEECH_MODEL,
    fileBinary,
    fileVadBinary,
    micBinary,
    modelDir,
    modelFor,
    speakBinary,
    speechModelDir,
    streamBinary,
    synthBinary,
    vadModel,
    type Engine,
    type VoiceModel,
} from "./catalogue.ts";
import { ensureSpeaker, ensureTranscriber } from "./ensure.ts";

const engine: Engine = { archive: "sherpa-onnx-test", url: "", sizeMb: 30 };

let root: string;
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ye-ensure-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const touch = (path: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
};

const installEngine = (): void => {
    for (const bin of [micBinary, fileBinary, streamBinary, fileVadBinary])
        touch(bin(engine, root));
    touch(vadModel(root));
};

const installModel = (model: VoiceModel): void => {
    for (const file of model.files) touch(join(modelDir(model, root), file));
};

const asker = (answer: string) => {
    const asked: ToolQuestion[] = [];
    return {
        asked,
        ask: async (q: ToolQuestion) => {
            asked.push(q);
            return answer;
        },
    };
};

describe("ensureTranscriber", () => {
    test("an installed model is used without asking", async () => {
        installEngine();
        installModel(modelFor("moonshine")!);
        const { ask, asked } = asker("Don't install");
        const ready = await ensureTranscriber({ engine, root, ask, progress: () => {} });
        expect(ready).toMatchObject({ ok: true, value: { model: { id: "moonshine" } } });
        expect(asked).toHaveLength(0);
    });

    test("the configured model wins over another installed one", async () => {
        installEngine();
        installModel(modelFor("moonshine")!);
        installModel(modelFor("parakeet")!);
        const ready = await ensureTranscriber({
            engine,
            root,
            configured: "parakeet",
            progress: () => {},
        });
        expect(ready).toMatchObject({ ok: true, value: { model: { id: "parakeet" } } });
    });

    test("nobody to ask: nothing is downloaded and the error says why", async () => {
        let installs = 0;
        const ready = await ensureTranscriber({
            engine,
            root,
            progress: () => {},
            install: async () => {
                installs += 1;
                return { ok: true };
            },
        });
        expect(ready.ok).toBe(false);
        if (!ready.ok) expect(ready.error).toContain("/voice setup");
        expect(installs).toBe(0);
    });

    test("declining downloads nothing", async () => {
        let installs = 0;
        const { ask, asked } = asker("Don't install");
        const ready = await ensureTranscriber({
            engine,
            root,
            ask,
            progress: () => {},
            install: async () => {
                installs += 1;
                return { ok: true };
            },
        });
        expect(ready.ok).toBe(false);
        if (!ready.ok) expect(ready.error).toContain("declined");
        expect(installs).toBe(0);
        expect(asked[0]!.options.map((o) => o.label)).toEqual([
            "Parakeet TDT 0.6B v3",
            "Whisper large-v3-turbo",
            "Moonshine base",
            "Don't install",
        ]);
        expect(asked[0]!.question).toContain("plus the 30 MB engine");
    });

    test("the chosen model is installed", async () => {
        const installed: string[] = [];
        const { ask } = asker("Moonshine base");
        const ready = await ensureTranscriber({
            engine,
            root,
            ask,
            progress: () => {},
            install: async (_engine, model) => {
                installed.push(model.id);
                return { ok: true };
            },
        });
        expect(installed).toEqual(["moonshine"]);
        expect(ready).toMatchObject({ ok: true, value: { model: { id: "moonshine" } } });
    });

    test("a requested model that is missing is the only one offered", async () => {
        installEngine();
        installModel(modelFor("parakeet")!);
        const { ask, asked } = asker("Don't install");
        await ensureTranscriber({
            engine,
            root,
            ask,
            requested: "whisper-turbo",
            progress: () => {},
        });
        expect(asked[0]!.options.map((o) => o.label)).toEqual([
            "Whisper large-v3-turbo",
            "Don't install",
        ]);
        expect(asked[0]!.question).not.toContain("engine");
    });

    test("an unknown model is refused", async () => {
        const ready = await ensureTranscriber({
            engine,
            root,
            requested: "gpt",
            progress: () => {},
        });
        expect(ready.ok).toBe(false);
    });

    test("no engine for this platform", async () => {
        const ready = await ensureTranscriber({ engine: null, root, progress: () => {} });
        expect(ready).toEqual({ ok: false, error: "Transcription runs on macOS and Linux only." });
    });
});

describe("ensureSpeaker", () => {
    test("installed: no question", async () => {
        touch(speakBinary(engine, root));
        touch(synthBinary(engine, root));
        for (const file of SPEECH_MODEL.files)
            touch(join(speechModelDir(SPEECH_MODEL, root), file));
        const { ask, asked } = asker("Don't install");
        expect(await ensureSpeaker({ engine, root, ask, progress: () => {} })).toEqual({
            ok: true,
            value: engine,
        });
        expect(asked).toHaveLength(0);
    });

    test("asks with the download size and installs on yes", async () => {
        let installs = 0;
        const { ask, asked } = asker(`Install (${SPEECH_MODEL.sizeMb + 30} MB)`);
        const ready = await ensureSpeaker({
            engine,
            root,
            ask,
            progress: () => {},
            install: async () => {
                installs += 1;
                return { ok: true };
            },
        });
        expect(ready.ok).toBe(true);
        expect(installs).toBe(1);
        expect(asked).toHaveLength(1);
    });

    test("declined", async () => {
        const { ask } = asker("Don't install");
        const ready = await ensureSpeaker({ engine, root, ask, progress: () => {} });
        expect(ready.ok).toBe(false);
    });
});
