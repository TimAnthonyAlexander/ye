import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    modelFor,
    speakBinary,
    speechEngineFor,
    speechModelDir,
    streamBinary,
    synthBinary,
    vadModel,
    type Engine,
    type VoiceModel,
} from "../voice/catalogue.ts";
import type { SlashCommandContext } from "./types.ts";
import type { VoiceRuntime } from "./voice.ts";
import { activeWakeTest, stopWakeTest } from "../voice/wakeTest.ts";
import { buildVoiceAlwaysCommand } from "./voiceAlways.ts";

const roots: string[] = [];
afterEach(() => {
    stopWakeTest();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const engine: Engine = engineFor("darwin", "arm64")!;
const speechEngine: Engine = speechEngineFor("darwin", "arm64")!;

const placeSpeech = (root: string): void => {
    mkdirSync(join(speakBinary(speechEngine, root), ".."), { recursive: true });
    writeFileSync(speakBinary(speechEngine, root), "");
    writeFileSync(synthBinary(speechEngine, root), "");
    const dir = speechModelDir(SPEECH_MODEL, root);
    mkdirSync(dir, { recursive: true });
    for (const file of SPEECH_MODEL.files) writeFileSync(join(dir, file), "");
};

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

const setup = (voice: VoiceConfig | undefined, pick: string | null = null) => {
    const root = mkdtempSync(join(tmpdir(), "ye-voice-always-"));
    roots.push(root);
    const messages: string[] = [];
    const edits: ConfigEdit[] = [];
    const installs: string[] = [];
    const ctx = {
        config: { voice },
        addSystemMessage: (text: string) => messages.push(text),
        streamOutput: () => ({ write: () => {}, close: () => {} }),
        pick: async () => pick,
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
    const run = (args: string) => buildVoiceAlwaysCommand(rt).execute(args, ctx);
    return { root, run, messages, edits, installs };
};

describe("/voice-always", () => {
    test("turns on with an installed streaming model and says how to use it", async () => {
        const s = setup({ enabled: true, model: "parakeet" });
        place(s.root, modelFor("parakeet")!);
        expect(await s.run("")).toEqual({ kind: "ok" });
        expect(s.installs).toEqual([]);
        expect(s.edits).toEqual([
            { path: "voice.enabled", value: true },
            { path: "voice.model", value: "parakeet" },
            { path: "voice.always", value: true },
        ]);
        expect(s.messages.at(-1)).toContain('Say "hey clanker"');
        expect(s.messages.at(-1)).toContain('Say "hey clanker stop"');
    });

    test("on Whisper it offers Parakeet and installs it", async () => {
        const s = setup({ enabled: true, model: "whisper-turbo" }, "switch");
        await s.run("on");
        expect(s.installs).toEqual(["parakeet"]);
        expect(s.edits).toContainEqual({ path: "voice.model", value: "parakeet" });
        expect(s.edits).toContainEqual({ path: "voice.always", value: true });
    });

    test("declining the switch changes nothing", async () => {
        const s = setup({ enabled: true, model: "whisper-turbo" }, "cancel");
        await s.run("");
        expect(s.installs).toEqual([]);
        expect(s.edits).toEqual([]);
    });

    test("off turns only hands-free off", async () => {
        const s = setup({ enabled: true, always: true });
        await s.run("off");
        expect(s.edits).toEqual([{ path: "voice.always", value: false }]);
    });

    test("phrases are set, and stop and cancel can be cleared", async () => {
        const s = setup({});
        await s.run("wake hey clanker, computer");
        await s.run("stop send it");
        await s.run("cancel none");
        expect(s.edits).toEqual([
            { path: "voice.wakePhrases", value: "hey clanker, computer" },
            { path: "voice.stopPhrases", value: "send it" },
            { path: "voice.cancelPhrases", value: "" },
        ]);
    });

    test("a new wake phrase brings its own cancel phrases", async () => {
        const s = setup({ enabled: true, model: "parakeet", wakePhrases: "hey claude" });
        place(s.root, modelFor("parakeet")!);
        await s.run("");
        expect(s.messages.at(-1)).toContain('Say "hey claude"');
        expect(s.messages.at(-1)).toContain('Say "hey claude stop"');
        await s.run("cancel default");
        expect(s.edits.at(-1)).toEqual({ path: "voice.cancelPhrases", value: undefined });
    });

    test("clear phrases follow the wake phrase and can be set, cleared or reset", async () => {
        const s = setup({ enabled: true, model: "parakeet", wakePhrases: "hey claude" });
        place(s.root, modelFor("parakeet")!);
        await s.run("");
        expect(s.messages.at(-1)).toContain('Say "hey claude clear the chat"');
        await s.run("clear hey claude fresh start");
        await s.run("clear none");
        await s.run("clear default");
        expect(s.edits.slice(-3)).toEqual([
            { path: "voice.clearPhrases", value: "hey claude fresh start" },
            { path: "voice.clearPhrases", value: "" },
            { path: "voice.clearPhrases", value: undefined },
        ]);
    });

    test("speech asks, installs, and turns spoken replies on", async () => {
        const s = setup({ enabled: true }, "install");
        await s.run("speech");
        expect(s.installs).toEqual(["speech"]);
        expect(s.edits).toEqual([{ path: "voice.speech", value: true }]);
        expect(s.messages.at(-1)).toContain('Say "hey clanker talk to me"');
    });

    test("declining the speech download changes nothing", async () => {
        const s = setup({ enabled: true }, "cancel");
        await s.run("speech on");
        expect(s.installs).toEqual([]);
        expect(s.edits).toEqual([]);
    });

    test("speech off, and talk phrases set or reset", async () => {
        const s = setup({ enabled: true, speech: true });
        await s.run("speech off");
        await s.run("talk hey clanker out loud");
        await s.run("talk default");
        expect(s.edits).toEqual([
            { path: "voice.speech", value: false },
            { path: "voice.talkPhrases", value: "hey clanker out loud" },
            { path: "voice.talkPhrases", value: undefined },
        ]);
    });

    test("the wake phrase cannot be cleared or empty", async () => {
        const s = setup({});
        expect((await s.run("wake none")).kind).toBe("error");
        expect((await s.run("wake , ,")).kind).toBe("error");
        expect(s.edits).toEqual([]);
    });

    test("test needs hands-free on", async () => {
        const s = setup({ enabled: true });
        expect((await s.run("test")).kind).toBe("error");
        expect(activeWakeTest()).toBeNull();
    });

    test("test starts, and test again ends it with the summary and the log", async () => {
        const s = setup({ enabled: true, always: true });
        await s.run("test");
        const running = activeWakeTest();
        expect(running?.logPath).toBe(join(s.root, "wake-test.log"));
        running!.frame({ sentences: [], partial: "" });
        running!.frame({ sentences: ["Hey Clanker."], partial: "" });
        await s.run("test");
        expect(activeWakeTest()).toBeNull();
        expect(s.messages.at(-1)).toContain("woke on 1 of 1 phrases");
        expect(readFileSync(join(s.root, "wake-test.log"), "utf8")).toContain('✓ "Hey Clanker."');
    });

    test("off ends a running test", async () => {
        const s = setup({ enabled: true, always: true });
        await s.run("test");
        await s.run("off");
        expect(activeWakeTest()).toBeNull();
    });

    test("silence and sound", async () => {
        const s = setup({});
        await s.run("silence 2.5");
        await s.run("sound off");
        expect((await s.run("silence 0")).kind).toBe("error");
        expect(s.edits).toEqual([
            { path: "voice.silenceSeconds", value: 2.5 },
            { path: "voice.wakeSound", value: false },
        ]);
    });
});
