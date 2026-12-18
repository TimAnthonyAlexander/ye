import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConfigEdit } from "../config/edit.ts";
import {
    engineFor,
    fileBinary,
    micBinary,
    modelDir,
    modelFor,
    streamBinary,
    vadModel,
    type Engine,
    type VoiceModel,
} from "../voice/catalogue.ts";
import type { SlashCommandContext } from "./types.ts";
import { buildVoiceCommand, type VoiceRuntime } from "./voice.ts";

const roots: string[] = [];
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const engine: Engine = engineFor("darwin", "arm64")!;

const placeModel = (root: string, model: VoiceModel): void => {
    mkdirSync(modelDir(model, root), { recursive: true });
    for (const file of model.files) writeFileSync(join(modelDir(model, root), file), "");
};

const placeEngine = (root: string): void => {
    mkdirSync(join(micBinary(engine, root), ".."), { recursive: true });
    writeFileSync(micBinary(engine, root), "");
    writeFileSync(fileBinary(engine, root), "");
    writeFileSync(streamBinary(engine, root), "");
    mkdirSync(join(vadModel(root), ".."), { recursive: true });
    writeFileSync(vadModel(root), "");
};

const setup = (opts: {
    voice?: { enabled?: boolean; model?: string };
    pick?: string | null | readonly (string | null)[];
}) => {
    const answers = Array.isArray(opts.pick) ? [...opts.pick] : null;
    const root = mkdtempSync(join(tmpdir(), "ye-voice-"));
    roots.push(root);
    const messages: string[] = [];
    const edits: ConfigEdit[] = [];
    const installs: string[] = [];
    const titles: string[] = [];
    const ctx = {
        config: { voice: opts.voice },
        addSystemMessage: (text: string) => messages.push(text),
        streamOutput: () => ({ write: () => {}, close: () => {} }),
        pick: async (payload: { title: string }) => {
            titles.push(payload.title);
            if (answers !== null) return answers.shift() ?? null;
            return (opts.pick as string | null | undefined) ?? null;
        },
        saveConfigEdits: async (next: readonly ConfigEdit[]) => {
            edits.push(...next);
        },
    } as unknown as SlashCommandContext;
    const rt: VoiceRuntime = {
        root,
        engine: () => engine,
        install: async (_engine, model) => {
            installs.push(model.id);
            placeEngine(root);
            placeModel(root, model);
            return { ok: true };
        },
        uninstall: (dir) => rmSync(dir, { recursive: true, force: true }),
        speechEngine: () => null,
        installSpeech: async () => ({ ok: true }),
    };
    return { root, ctx, rt, messages, edits, installs, titles };
};

describe("/voice", () => {
    test("first use picks a model, installs it and turns dictation on", async () => {
        const s = setup({ pick: ["parakeet", "no"] });
        const result = await buildVoiceCommand(s.rt).execute("", s.ctx);
        expect(result).toEqual({ kind: "ok" });
        expect(s.titles[0]).toContain("runs on this machine");
        expect(s.titles[1]).toContain("hands-free");
        expect(s.installs).toEqual(["parakeet"]);
        expect(s.edits).toEqual([
            { path: "voice.enabled", value: true },
            { path: "voice.model", value: "parakeet" },
        ]);
        expect(s.messages).toContainEqual(expect.stringContaining("Hold Space"));
    });

    test("once on, /voice shows the status and how to run the setup again", async () => {
        const s = setup({ voice: { enabled: true, model: "parakeet" } });
        await buildVoiceCommand(s.rt).execute("", s.ctx);
        expect(s.titles).toEqual([]);
        expect(s.messages.at(-1)).toContain("/voice setup");
    });

    test("cancelling the picker downloads nothing", async () => {
        const s = setup({ pick: null });
        await buildVoiceCommand(s.rt).execute("", s.ctx);
        expect(s.installs).toEqual([]);
        expect(s.edits).toEqual([]);
    });

    test("an installed model is switched on without asking", async () => {
        const s = setup({ voice: { enabled: false, model: "moonshine" } });
        placeEngine(s.root);
        placeModel(s.root, modelFor("moonshine")!);
        await buildVoiceCommand(s.rt).execute("on", s.ctx);
        expect(s.titles).toEqual([]);
        expect(s.installs).toEqual([]);
        expect(s.edits[0]).toEqual({ path: "voice.enabled", value: true });
    });

    test("off turns it off", async () => {
        const s = setup({ voice: { enabled: true } });
        await buildVoiceCommand(s.rt).execute("off", s.ctx);
        expect(s.edits).toEqual([{ path: "voice.enabled", value: false }]);
    });

    test("a platform without an engine says so", async () => {
        const s = setup({});
        const rt = { ...s.rt, engine: () => null };
        const result = await buildVoiceCommand(rt).execute("", s.ctx);
        expect(result.kind).toBe("error");
    });

    test("an unknown subcommand is an error", async () => {
        const s = setup({});
        const result = await buildVoiceCommand(s.rt).execute("louder", s.ctx);
        expect(result.kind).toBe("error");
    });
});
