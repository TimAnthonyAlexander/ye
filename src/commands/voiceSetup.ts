import type { ConfigEdit } from "../config/edit.ts";
import type { VoiceConfig } from "../config/types.ts";
import type { VoiceModel } from "../voice/catalogue.ts";
import { isSpeechInstalled } from "../voice/install.ts";
import { DEFAULT_WAKE_PHRASES, parsePhrases, talkPhrasesOf } from "../voice/wake.ts";
import { TRAIN_TRIES } from "../voice/wakeAliases.ts";
import type { SlashCommandContext, SlashCommandResult } from "./types.ts";
import { HOW, installIfMissing, pickModel, unsupported, type VoiceRuntime } from "./voice.ts";
import {
    installSpeech,
    phraseLines,
    speechDownloadMb,
    streamingModel,
    train,
} from "./voiceAlways.ts";

const STOPPED = "Setup stopped. What was set so far stays; /voice setup starts it again.";

const withEdits = (voice: VoiceConfig, edits: readonly ConfigEdit[]): VoiceConfig => {
    const next: Record<string, unknown> = { ...voice };
    for (const edit of edits) {
        const key = edit.path.slice("voice.".length);
        if (edit.value === undefined) delete next[key];
        else next[key] = edit.value;
    }
    return next as VoiceConfig;
};

const first = (phrases: string): string => phrases.split(",")[0]!.trim();

// A phrase of one word, or of short common-looking words, wakes Ye on everyday speech.
export const riskyPhrase = (phrase: string): boolean => {
    const words = parsePhrases(phrase)[0] ?? [];
    return words.length < 2 || words.every((word) => word.length <= 4);
};

// Asks for a wake phrase until one is typed that the user accepts; null on Esc.
const askPhrase = async (ctx: SlashCommandContext, current: string): Promise<string | null> => {
    let initial = current;
    for (;;) {
        const typed = await ctx.askText(
            "Your wake phrase",
            "Two or three words, at least one of them unusual: a common word wakes Ye by accident.",
            initial,
        );
        if (typed === null) return null;
        const phrase = typed.trim();
        if (parsePhrases(phrase).length === 0) continue;
        if (!riskyPhrase(phrase)) return phrase;
        const choice = await ctx.pick({
            title: `"${phrase}" is short or common, so everyday speech may wake Ye. Use it anyway?`,
            options: [
                { id: "again", label: "Type another" },
                { id: "use", label: "Use it anyway" },
            ],
            initialId: "again",
        });
        if (choice === null) return null;
        if (choice === "use") return phrase;
        initial = phrase;
    }
};

// /voice the first time, and /voice setup: dictation, then hands-free, the wake
// phrase, text-to-speech and training, one question at a time. Esc stops it and
// keeps what was set.
export const runVoiceSetup = async (
    ctx: SlashCommandContext,
    rt: VoiceRuntime,
): Promise<SlashCommandResult> => {
    const engine = rt.engine();
    if (engine === null) return unsupported();
    let voice: VoiceConfig = { ...ctx.config.voice };
    const apply = async (edits: readonly ConfigEdit[]): Promise<void> => {
        await ctx.saveConfigEdits(edits);
        voice = withEdits(voice, edits);
    };
    const stopped = (): SlashCommandResult => {
        ctx.addSystemMessage(STOPPED);
        return { kind: "ok" };
    };

    let model: VoiceModel | null = await pickModel(
        ctx,
        engine,
        rt,
        `Dictation model: turns what you say into text. It downloads to ${rt.root} and runs on this machine.`,
    );
    if (model === null) {
        ctx.addSystemMessage("Cancelled. Nothing was downloaded.");
        return { kind: "ok" };
    }
    let failed = await installIfMissing(ctx, engine, model, rt);
    if (failed !== null) return { kind: "error", message: failed };
    await apply([
        { path: "voice.enabled", value: true },
        { path: "voice.model", value: model.id },
    ]);
    ctx.addSystemMessage(`Dictation is on with ${model.label}. ${HOW}`);

    const handsFree = await ctx.pick({
        title: "Also listen hands-free for a wake phrase?",
        options: [
            {
                id: "no",
                label: "No, only while I hold Space",
                description: "the microphone is on only while you hold it",
            },
            {
                id: "yes",
                label: "Yes, listen for a wake phrase",
                description: "say it, then your message; the microphone stays on while Ye runs",
            },
        ],
        initialId: voice.always === true ? "yes" : "no",
    });
    if (handsFree === null) return stopped();
    if (handsFree === "no") {
        if (voice.always === true) await apply([{ path: "voice.always", value: false }]);
        ctx.addSystemMessage("Voice is set up. /voice setup asks these questions again.");
        return { kind: "ok" };
    }
    model = await streamingModel(ctx, model);
    if (model === null) return stopped();
    failed = await installIfMissing(ctx, engine, model, rt);
    if (failed !== null) return { kind: "error", message: failed };

    const current = first(voice.wakePhrases ?? DEFAULT_WAKE_PHRASES);
    const phraseChoice = await ctx.pick({
        title: "Wake phrase: what you say before each message.",
        options: [
            {
                id: "keep",
                label: `"${current}"`,
                description:
                    current === DEFAULT_WAKE_PHRASES ? "the default" : "the one you have now",
            },
            { id: "own", label: "Type my own" },
        ],
        initialId: "keep",
    });
    if (phraseChoice === null) return stopped();
    const phrase = phraseChoice === "own" ? await askPhrase(ctx, current) : current;
    if (phrase === null) return stopped();
    const changed = phrase !== current;
    await apply([
        { path: "voice.model", value: model.id },
        { path: "voice.always", value: true },
        ...(changed
            ? [
                  { path: "voice.wakePhrases", value: phrase },
                  // Aliases are spellings of the old phrase.
                  { path: "voice.wakeAliases", value: undefined },
              ]
            : []),
    ]);

    const speechEngine = rt.speechEngine();
    if (speechEngine !== null) {
        const talk = first(talkPhrasesOf(voice));
        const installed = isSpeechInstalled(speechEngine, rt.root);
        const aloud = await ctx.pick({
            title: "Read replies aloud with text-to-speech?",
            options: [
                { id: "no", label: "No, text only" },
                {
                    id: "yes",
                    label: `Yes, when I say "${talk}"`,
                    description: installed
                        ? "installed"
                        : `downloads ${speechDownloadMb(speechEngine, rt)} MB, runs on this machine`,
                },
            ],
            initialId: voice.speech === true ? "yes" : "no",
        });
        if (aloud === null) return stopped();
        if (aloud === "yes") {
            failed = await installSpeech(ctx, rt, speechEngine);
            if (failed !== null) return { kind: "error", message: failed };
            await apply([{ path: "voice.speech", value: true }]);
        } else if (voice.speech === true) {
            await apply([{ path: "voice.speech", value: false }]);
        }
    }

    const trainNow = await ctx.pick({
        title: `Train "${phrase}" on your voice? You say it ${TRAIN_TRIES} times from where you usually sit, about a minute, and Ye learns how the recognizer hears you.`,
        options: [
            { id: "train", label: "Train now", description: "fewer missed wake phrases" },
            { id: "later", label: "Later", description: "/voice-always train" },
        ],
        initialId: "train",
    });
    if (trainNow === null) return stopped();
    if (trainNow === "train") {
        const trained = await train(ctx, rt, voice);
        if (trained.kind === "error") ctx.addSystemMessage(trained.message);
    }

    ctx.addSystemMessage(
        [
            `Voice is set up with ${model.label}. Hold Space to dictate; the microphone now also listens for "${phrase}".`,
            ...phraseLines(voice, voice.speech === true),
            "/voice setup asks these questions again; /voice-always status shows every phrase.",
        ].join("\n"),
    );
    return { kind: "ok" };
};
