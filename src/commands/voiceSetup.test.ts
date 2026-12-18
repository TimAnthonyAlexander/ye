import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConfigEdit } from "../config/edit.ts";
import type { VoiceConfig } from "../config/types.ts";
import {
    SPEECH_MODEL,
    engineFor,
    fileBinary,
    micBinary,
    modelDir,
    speakBinary,
    speechEngineFor,
    speechModelDir,
    streamBinary,
    synthBinary,
    vadModel,
    type Engine,
    type VoiceModel,
} from "../voice/catalogue.ts";
import { activeWakeTest, stopWakeTest } from "../voice/wakeTest.ts";
import type { SlashCommandContext } from "./types.ts";
import type { VoiceRuntime } from "./voice.ts";
import { riskyPhrase, runVoiceSetup } from "./voiceSetup.ts";

const roots: string[] = [];
afterEach(() => {
    stopWakeTest();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const engine: Engine = engineFor("darwin", "arm64")!;
const speechEngine: Engine = speechEngineFor("darwin", "arm64")!;

const place = (root: string, model: VoiceModel): void => {
    mkdirSync(join(micBinary(engine, root), ".."), { recursive: true });
    for (const bin of [
        micBinary(engine, root),
        fileBinary(engine, root),
        streamBinary(engine, root),
    ])
        writeFileSync(bin, "");
    mkdirSync(join(vadModel(root), ".."), { recursive: true });
    writeFileSync(vadModel(root), "");
    mkdirSync(modelDir(model, root), { recursive: true });
    for (const file of model.files) writeFileSync(join(modelDir(model, root), file), "");
};

const placeSpeech = (root: string): void => {
    mkdirSync(join(speakBinary(speechEngine, root), ".."), { recursive: true });
    writeFileSync(speakBinary(speechEngine, root), "");
    writeFileSync(synthBinary(speechEngine, root), "");
    const dir = speechModelDir(SPEECH_MODEL, root);
    mkdirSync(dir, { recursive: true });
    for (const file of SPEECH_MODEL.files) writeFileSync(join(dir, file), "");
};

// Each picker and text prompt takes the next scripted answer; null is Esc.
const setup = (
    picks: readonly (string | null)[],
    texts: readonly (string | null)[] = [],
    voice?: VoiceConfig,
) => {
    const root = mkdtempSync(join(tmpdir(), "ye-voice-setup-"));
    roots.push(root);
    const pickQueue = [...picks];
    const textQueue = [...texts];
    const titles: string[] = [];
    const messages: string[] = [];
    const edits: ConfigEdit[] = [];
    const installs: string[] = [];
    const ctx = {
        config: { voice },
        model: "claude-opus-5-5",
        pick: async (payload: { title: string }) => {
            titles.push(payload.title);
            return pickQueue.shift() ?? null;
        },
        askText: async (title: string) => {
            titles.push(title);
            return textQueue.shift() ?? null;
        },
        callModel: async () => '{"keep": [1]}',
        addSystemMessage: (text: string) => messages.push(text),
        streamOutput: () => ({ write: () => {}, close: () => {} }),
        saveConfigEdits: async (next: readonly ConfigEdit[]) => {
            edits.push(...next);
        },
    } as unknown as SlashCommandContext;
    const rt: VoiceRuntime = {
        root,
        engine: () => engine,
        install: async (_engine, model) => {
            installs.push(model.id);
            place(root, model);
            return { ok: true };
        },
        uninstall: () => {},
        speechEngine: () => speechEngine,
        installSpeech: async () => {
            installs.push("speech");
            placeSpeech(root);
            return { ok: true };
        },
    };
    return { run: () => runVoiceSetup(ctx, rt), titles, messages, edits, installs };
};

describe("voice setup", () => {
    test("all the way: hands-free, own phrase, text-to-speech, train later", async () => {
        const s = setup(["parakeet", "yes", "own", "yes", "later"], ["hey jarvis"]);
        expect(await s.run()).toEqual({ kind: "ok" });
        expect(s.installs).toEqual(["parakeet", "speech"]);
        expect(s.edits).toEqual([
            { path: "voice.enabled", value: true },
            { path: "voice.model", value: "parakeet" },
            { path: "voice.model", value: "parakeet" },
            { path: "voice.always", value: true },
            { path: "voice.wakePhrases", value: "hey jarvis" },
            { path: "voice.wakeAliases", value: undefined },
            { path: "voice.speech", value: true },
        ]);
        expect(s.titles[4]).toBe("Read replies aloud with text-to-speech?");
        const summary = s.messages.at(-1)!;
        expect(summary).toContain('listens for "hey jarvis"');
        expect(summary).toContain('Say "hey jarvis stop"');
        expect(summary).toContain('Say "hey jarvis talk to me"');
    });

    test("Space only stops after dictation", async () => {
        const s = setup(["moonshine", "no"]);
        await s.run();
        expect(s.titles).toHaveLength(2);
        expect(s.edits.map((e) => e.path)).toEqual(["voice.enabled", "voice.model"]);
    });

    test("Whisper is switched to Parakeet for hands-free", async () => {
        const s = setup(["whisper-turbo", "yes", "switch", "keep", "no", "later"]);
        await s.run();
        expect(s.installs).toEqual(["whisper-turbo", "parakeet"]);
        expect(s.edits).toContainEqual({ path: "voice.model", value: "parakeet" });
        expect(s.edits).not.toContainEqual({ path: "voice.speech", value: true });
    });

    test("a risky phrase is asked about and can be typed again", async () => {
        const s = setup(
            ["parakeet", "yes", "own", "again", "no", "later"],
            ["computer", "hey computer"],
        );
        await s.run();
        expect(s.titles).toContainEqual(expect.stringContaining('"computer" is short or common'));
        expect(s.edits).toContainEqual({ path: "voice.wakePhrases", value: "hey computer" });
    });

    test("Esc stops the setup and keeps what was set", async () => {
        const s = setup(["parakeet", "yes", null]);
        await s.run();
        expect(s.messages.at(-1)).toContain("Setup stopped");
        expect(s.edits.map((e) => e.path)).toEqual(["voice.enabled", "voice.model"]);
    });

    test("train now runs the training for the phrase just set", async () => {
        const s = setup(["parakeet", "yes", "keep", "no", "train"]);
        const done = s.run();
        for (let i = 0; i < 20 && activeWakeTest() === null; i++) await Bun.sleep(0);
        expect(activeWakeTest()?.target).toBe(15);
        stopWakeTest();
        await done;
        expect(s.messages.at(-1)).toContain("Voice is set up");
    });
});

test("riskyPhrase flags one word and short common words", () => {
    expect(riskyPhrase("computer")).toBe(true);
    expect(riskyPhrase("hey you")).toBe(true);
    expect(riskyPhrase("hey clanker")).toBe(false);
    expect(riskyPhrase("ok jarvis")).toBe(false);
});
