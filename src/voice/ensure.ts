import { existsSync } from "node:fs";
import { STT_DIR } from "../storage/paths.ts";
import type { ToolQuestion } from "../tools/types.ts";
import {
    DEFAULT_VOICE_MODEL,
    SPEECH_MODEL,
    VOICE_MODELS,
    engineFor,
    fileVadBinary,
    modelFor,
    speechEngineFor,
    type Engine,
    type VoiceModel,
} from "./catalogue.ts";
import {
    installSpeech,
    installVoice,
    isEngineInstalled,
    isModelInstalled,
    isSpeechEngineInstalled,
    isSpeechInstalled,
    type InstallOptions,
    type InstallResult,
} from "./install.ts";

export type Ready<T> =
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: string };

const DECLINE = "Don't install";

export interface EnsureOptions {
    // Absent where nobody can answer: then nothing is downloaded.
    readonly ask?: (question: ToolQuestion) => Promise<string>;
    readonly progress: (line: string) => void;
    readonly root?: string;
}

export interface TranscriberOptions extends EnsureOptions {
    // The model the call asked for, by id; else the one dictation uses.
    readonly requested?: string;
    readonly configured?: string;
    readonly engine?: Engine | null;
    readonly install?: (
        engine: Engine,
        model: VoiceModel,
        opts: InstallOptions,
    ) => Promise<InstallResult>;
}

export interface Transcriber {
    readonly engine: Engine;
    readonly model: VoiceModel;
}

const nobodyToAsk = (what: string, mb: number): string =>
    `${what} is not installed: a one-time download of about ${mb} MB to ~/.ye/stt, which the user has to approve, and nobody can be asked here. Tell the user to run /voice setup, or to ask again in an interactive session.`;

export const ensureTranscriber = async (opts: TranscriberOptions): Promise<Ready<Transcriber>> => {
    const root = opts.root ?? STT_DIR;
    const engine = opts.engine === undefined ? engineFor() : opts.engine;
    if (engine === null) {
        return { ok: false, error: "Transcription runs on macOS and Linux only." };
    }
    const requested = opts.requested === undefined ? undefined : modelFor(opts.requested);
    if (opts.requested !== undefined && requested === undefined) {
        return {
            ok: false,
            error: `unknown model "${opts.requested}"; use one of ${VOICE_MODELS.map((m) => m.id).join(", ")}`,
        };
    }
    const engineReady = isEngineInstalled(engine, root) && existsSync(fileVadBinary(engine, root));
    const preferred = modelFor(opts.configured ?? DEFAULT_VOICE_MODEL) ?? VOICE_MODELS[0]!;
    const candidates =
        requested !== undefined
            ? [requested]
            : [preferred, ...VOICE_MODELS.filter((m) => m !== preferred)];
    if (engineReady) {
        const ready = candidates.find((m) => isModelInstalled(m, root));
        if (ready !== undefined) return { ok: true, value: { engine, model: ready } };
    }

    const offered = requested !== undefined ? [requested] : candidates;
    const extra = engineReady ? 0 : engine.sizeMb;
    if (opts.ask === undefined) {
        return { ok: false, error: nobodyToAsk("Speech recognition", offered[0]!.sizeMb + extra) };
    }
    const answer = await opts.ask({
        question: `Transcribing needs a local speech recognition model, downloaded once to ~/.ye/stt${extra > 0 ? ` (plus the ${extra} MB engine)` : ""}. Install one?`,
        options: [
            ...offered.map((m) => ({
                label: m.label,
                description: `${m.sizeMb} MB · ${[...m.pros, ...m.cons].join(", ")}`,
            })),
            { label: DECLINE },
        ],
    });
    const model = offered.find((m) => m.label === answer);
    if (model === undefined) {
        return {
            ok: false,
            error: "The user declined the download. Do not call Transcribe again unless they ask for it.",
        };
    }
    const installed = await (opts.install ?? installVoice)(engine, model, {
        root,
        onProgress: opts.progress,
    });
    if (!installed.ok) {
        return { ok: false, error: `Installing ${model.label} failed: ${installed.error}` };
    }
    return { ok: true, value: { engine, model } };
};

export interface SpeakerOptions extends EnsureOptions {
    readonly engine?: Engine | null;
    readonly install?: (engine: Engine, opts: InstallOptions) => Promise<InstallResult>;
}

export const ensureSpeaker = async (opts: SpeakerOptions): Promise<Ready<Engine>> => {
    const root = opts.root ?? STT_DIR;
    const engine = opts.engine === undefined ? speechEngineFor() : opts.engine;
    if (engine === null) {
        return { ok: false, error: "Speech synthesis runs on macOS and Linux only." };
    }
    if (isSpeechInstalled(engine, root)) return { ok: true, value: engine };
    const mb = SPEECH_MODEL.sizeMb + (isSpeechEngineInstalled(engine, root) ? 0 : engine.sizeMb);
    if (opts.ask === undefined) {
        return { ok: false, error: nobodyToAsk("Text-to-speech", mb) };
    }
    const install = `Install (${mb} MB)`;
    const answer = await opts.ask({
        question: `Speaking needs ${SPEECH_MODEL.label}, a local text-to-speech model for ${SPEECH_MODEL.languages.size} languages, downloaded once to ~/.ye/stt. Install it?`,
        options: [{ label: install }, { label: DECLINE }],
    });
    if (answer !== install) {
        return {
            ok: false,
            error: "The user declined the download. Do not call Speak again unless they ask for it.",
        };
    }
    const installed = await (opts.install ?? installSpeech)(engine, {
        root,
        onProgress: opts.progress,
    });
    if (!installed.ok) {
        return { ok: false, error: `Installing ${SPEECH_MODEL.label} failed: ${installed.error}` };
    }
    return { ok: true, value: engine };
};
