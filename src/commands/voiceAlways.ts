import { homedir } from "node:os";
import { join } from "node:path";
import type { ConfigEdit } from "../config/edit.ts";
import type { VoiceConfig } from "../config/types.ts";
import {
    DEFAULT_VOICE_MODEL,
    SPEECH_MODEL,
    modelFor,
    type Engine,
    type VoiceModel,
} from "../voice/catalogue.ts";
import { configuredModel } from "../voice/index.ts";
import { isSpeechEngineInstalled, isSpeechInstalled } from "../voice/install.ts";
import {
    DEFAULT_SILENCE_SECONDS,
    DEFAULT_WAKE_PHRASES,
    cancelPhrasesOf,
    clearPhrasesOf,
    parsePhrases,
    talkPhrasesOf,
    wakeSettings,
} from "../voice/wake.ts";
import {
    TRAIN_TRIES,
    aliasCandidates,
    aliasMessages,
    mergeAliases,
    parseKept,
} from "../voice/wakeAliases.ts";
import {
    WakeTest,
    activeWakeTest,
    startWakeTest,
    stopWakeTest,
    summaryLine,
} from "../voice/wakeTest.ts";
import type { SlashCommand, SlashCommandContext, SlashCommandResult } from "./types.ts";
import { defaultVoiceRuntime, installIfMissing, unsupported, type VoiceRuntime } from "./voice.ts";

const USAGE =
    "/voice-always [on|off|status] · train [stop] · test [stop] · wake <phrases> · stop <phrases|none> · cancel <phrases|none|default> · clear <phrases|none|default> · talk <phrases|none|default> · speech on|off · silence <seconds> · sound on|off";
const NONE = new Set(["none", "clear", "off", "-"]);

const speechInstalled = (rt: VoiceRuntime): boolean => {
    const engine = rt.speechEngine();
    return engine !== null && isSpeechInstalled(engine, rt.root);
};

const speechLine = (ctx: SlashCommandContext, rt: VoiceRuntime): string => {
    if (ctx.config.voice?.speech !== true) return "off (/voice-always speech turns it on)";
    return speechInstalled(rt)
        ? `on, ${SPEECH_MODEL.label}`
        : "on, but not installed (/voice-always speech installs it)";
};

const statusLines = (ctx: SlashCommandContext, rt: VoiceRuntime): string => {
    const voice = ctx.config.voice;
    const model = configuredModel(ctx.config);
    const on = voice?.always === true && voice.enabled === true;
    return [
        `Hands-free voice ${on ? "on" : "off"}`,
        `  wake     ${voice?.wakePhrases ?? DEFAULT_WAKE_PHRASES}`,
        `  aliases  ${voice?.wakeAliases || "none (/voice-always train learns them from your voice)"}`,
        `  stop     ${voice?.stopPhrases || "none"}`,
        `  cancel   ${cancelPhrasesOf(voice) || "none"}${voice?.cancelPhrases === undefined ? " (follows the wake phrases)" : ""}`,
        `  clear    ${clearPhrasesOf(voice) || "none"}${voice?.clearPhrases === undefined ? " (follows the wake phrases)" : ""}`,
        `  talk     ${talkPhrasesOf(voice) || "none"}${voice?.talkPhrases === undefined ? " (follows the wake phrases)" : ""}`,
        `  speech   ${speechLine(ctx, rt)}`,
        `  silence  ${voice?.silenceSeconds ?? DEFAULT_SILENCE_SECONDS}s`,
        `  sound    ${voice?.wakeSound === false ? "off" : "on"}`,
        `  model    ${model.label}${model.streams ? "" : " (cannot listen all the time; /voice-always switches to Parakeet)"}`,
        `  ${USAGE}`,
    ].join("\n");
};

const save = async (
    ctx: SlashCommandContext,
    edits: readonly ConfigEdit[],
    message: string,
): Promise<SlashCommandResult> => {
    await ctx.saveConfigEdits(edits);
    ctx.addSystemMessage(message);
    return { kind: "ok" };
};

type PhrasePath =
    | "voice.wakePhrases"
    | "voice.stopPhrases"
    | "voice.cancelPhrases"
    | "voice.clearPhrases"
    | "voice.talkPhrases";

// Unset, these follow the wake phrases.
const FOLLOWS_WAKE: ReadonlySet<PhrasePath> = new Set([
    "voice.cancelPhrases",
    "voice.clearPhrases",
    "voice.talkPhrases",
]);

const setPhrases = async (
    ctx: SlashCommandContext,
    rt: VoiceRuntime,
    path: PhrasePath,
    what: string,
    value: string,
    canClear: boolean,
): Promise<SlashCommandResult> => {
    if (value.length === 0) {
        ctx.addSystemMessage(statusLines(ctx, rt));
        return { kind: "ok" };
    }
    if (FOLLOWS_WAKE.has(path) && value.toLowerCase() === "default") {
        return await save(
            ctx,
            [{ path, value: undefined }],
            `${what[0]!.toUpperCase()}${what.slice(1)} phrases follow the wake phrases again.`,
        );
    }
    if (NONE.has(value.toLowerCase())) {
        if (!canClear) return { kind: "error", message: "There has to be a wake phrase." };
        return await save(ctx, [{ path, value: "" }], `No ${what} phrases.`);
    }
    if (parsePhrases(value).length === 0) {
        return {
            kind: "error",
            message: `No words in \`${value}\`. Separate phrases with commas.`,
        };
    }
    return await save(
        ctx,
        [{ path, value }],
        `${what[0]!.toUpperCase()}${what.slice(1)} phrases: ${value}`,
    );
};

// Only a streaming model can listen all the time: the model to listen with,
// or null when the user keeps the one that cannot.
export const streamingModel = async (
    ctx: SlashCommandContext,
    model: VoiceModel,
): Promise<VoiceModel | null> => {
    if (model.streams) return model;
    const parakeet = modelFor(DEFAULT_VOICE_MODEL)!;
    const choice = await ctx.pick({
        title: `${model.label} decodes too slowly to listen all the time. Switch to ${parakeet.label}?`,
        options: [
            {
                id: "switch",
                label: `Switch to ${parakeet.label}`,
                description: `live transcription, ${parakeet.cons.join(", ")}`,
            },
            { id: "cancel", label: "Cancel", description: "nothing changes" },
        ],
        initialId: "switch",
    });
    return choice === "switch" ? parakeet : null;
};

const first = (phrases: string): string => phrases.split(",")[0]!.trim();

// What to say, for the message that turns hands-free on.
export const phraseLines = (voice: VoiceConfig | undefined, speech: boolean): string[] => {
    const wake = first(voice?.wakePhrases ?? DEFAULT_WAKE_PHRASES);
    const cancel = first(cancelPhrasesOf(voice));
    const clear = first(clearPhrasesOf(voice));
    const talk = first(talkPhrasesOf(voice));
    const silence = voice?.silenceSeconds ?? DEFAULT_SILENCE_SECONDS;
    return [
        `Say "${wake}", then your message: it sends after ${silence}s of silence.`,
        ...(cancel.length > 0 ? [`Say "${cancel}" to stop a running turn, like Ctrl+C.`] : []),
        ...(clear.length > 0 ? [`Say "${clear}" to clear the chat, like /clear.`] : []),
        speech
            ? talk.length > 0
                ? `Say "${talk}", then your message, to hear the reply read aloud.`
                : "Text-to-speech is on, but there is no talk phrase: /voice-always talk default."
            : "/voice-always speech adds text-to-speech for replies.",
    ];
};

const turnOn = async (ctx: SlashCommandContext, rt: VoiceRuntime): Promise<SlashCommandResult> => {
    const engine = rt.engine();
    if (engine === null) return unsupported();
    const model = await streamingModel(ctx, configuredModel(ctx.config));
    if (model === null) {
        ctx.addSystemMessage("Cancelled. Hands-free voice stays off.");
        return { kind: "ok" };
    }
    const failed = await installIfMissing(ctx, engine, model, rt);
    if (failed !== null) return { kind: "error", message: failed };

    const voice = ctx.config.voice;
    const speech = voice?.speech === true && speechInstalled(rt);
    return await save(
        ctx,
        [
            { path: "voice.enabled", value: true },
            { path: "voice.model", value: model.id },
            { path: "voice.always", value: true },
        ],
        [
            `Hands-free voice is on with ${model.label}. The microphone stays open while Ye runs.`,
            ...phraseLines(voice, speech),
            "/voice-always off turns it off; /voice-always status shows the phrases.",
        ].join("\n"),
    );
};

const shortPath = (path: string): string => {
    const home = homedir();
    return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
};

const handsFreeOn = (voice: VoiceConfig | undefined): boolean =>
    voice?.always === true && voice.enabled === true;

const TRAINING_RUNS = "Wake training is running; /voice-always train stops it.";

const endTest = (ctx: SlashCommandContext): SlashCommandResult => {
    if (activeWakeTest()?.target != null) return { kind: "error", message: TRAINING_RUNS };
    const test = stopWakeTest();
    if (test === null) {
        ctx.addSystemMessage("No wake test is running.");
        return { kind: "ok" };
    }
    ctx.addSystemMessage(
        `Wake test done: ${summaryLine(test.finish())}.\nEvery phrase is in ${shortPath(test.logPath)}.`,
    );
    return { kind: "ok" };
};

const startTest = (ctx: SlashCommandContext, rt: VoiceRuntime): SlashCommandResult => {
    const voice = ctx.config.voice;
    if (!handsFreeOn(voice)) return { kind: "error", message: HANDS_FREE_OFF };
    const wakeText = voice?.wakePhrases ?? DEFAULT_WAKE_PHRASES;
    const test = new WakeTest(wakeSettings(voice), join(rt.root, "wake-test.log"), wakeText);
    startWakeTest(test);
    const wake = wakeText.split(",")[0]!.trim();
    ctx.addSystemMessage(
        [
            `Wake test running. Say "${wake}" from where you usually sit, with a pause after each, as many times as you like (20 is a good number).`,
            "Every phrase heard shows under the input and is written to the log; a hit plays the wake sound. Nothing is sent meanwhile.",
            `/voice-always test again ends it. Log: ${shortPath(test.logPath)}`,
        ].join("\n"),
    );
    return { kind: "ok" };
};

const HANDS_FREE_OFF = "Turn hands-free voice on first: /voice-always on";

const listOf = (texts: readonly string[]): string => texts.map((text) => `"${text}"`).join(", ");

// Listens for TRAIN_TRIES tries at the wake phrase, then has the session's model
// pick which misses to keep as aliases. `voice` is the config to train for,
// which may not be saved yet when a new wake phrase starts it.
export const train = async (
    ctx: SlashCommandContext,
    rt: VoiceRuntime,
    voice: VoiceConfig | undefined,
): Promise<SlashCommandResult> => {
    if (!handsFreeOn(voice)) return { kind: "error", message: HANDS_FREE_OFF };
    const wakeText = voice?.wakePhrases ?? DEFAULT_WAKE_PHRASES;
    const wake = wakeText.split(",")[0]!.trim();
    const test = new WakeTest(
        wakeSettings(voice),
        join(rt.root, "wake-train.log"),
        wakeText,
        TRAIN_TRIES,
    );
    startWakeTest(test);
    ctx.addSystemMessage(
        [
            `Wake training: say "${wake}" ${TRAIN_TRIES} times from where you usually sit, at your normal volume, with a pause after each.`,
            "Each one shows under the input as it is heard; nothing is sent meanwhile.",
            "/voice-always train again stops early and uses what was heard so far.",
        ].join("\n"),
    );

    const end = await test.done;
    stopWakeTest(end);
    const summary = test.finish();
    if (end === "cancelled") {
        ctx.addSystemMessage("Wake training cancelled. Nothing changes.");
        return { kind: "ok" };
    }
    if (summary.phrases === 0) {
        ctx.addSystemMessage("Wake training heard nothing. Nothing changes.");
        return { kind: "ok" };
    }
    const candidates = aliasCandidates(test.misses(), voice?.wakeAliases);
    const heard = `Heard ${summary.phrases}, ${summary.woke} woke as is.`;
    if (candidates.length === 0) {
        ctx.addSystemMessage(`Wake training done. ${heard} No new spellings to keep.`);
        return { kind: "ok" };
    }

    ctx.addSystemMessage(
        `${heard} Asking ${ctx.model} which of the ${candidates.length} other spellings to keep…`,
    );
    const log = shortPath(test.logPath);
    let raw: string;
    try {
        raw = await ctx.callModel(aliasMessages(wake, candidates), "wakeAliases");
    } catch (err) {
        return {
            kind: "error",
            message: `Could not ask the model (${(err as Error).message}). Nothing changes; what was heard is in ${log}.`,
        };
    }
    const kept = parseKept(raw, candidates);
    if (kept === null) {
        return {
            kind: "error",
            message: `The model's answer was not the list asked for. Nothing changes; what was heard is in ${log}.`,
        };
    }
    const dropped = candidates.filter((text) => !kept.includes(text));
    const all = mergeAliases(voice?.wakeAliases, kept);
    if (kept.length > 0) await ctx.saveConfigEdits([{ path: "voice.wakeAliases", value: all }]);
    ctx.addSystemMessage(
        [
            `Wake training done. ${heard}`,
            kept.length > 0 ? `Kept as aliases: ${listOf(kept)}` : "Kept none of them.",
            ...(dropped.length > 0 ? [`Dropped: ${listOf(dropped)}`] : []),
            ...(kept.length > 0
                ? [`All aliases: ${all}. Edit them in /config (wakeAliases).`]
                : []),
        ].join("\n"),
    );
    return { kind: "ok" };
};

const setWake = async (
    ctx: SlashCommandContext,
    rt: VoiceRuntime,
    value: string,
): Promise<SlashCommandResult> => {
    if (value.length === 0 || NONE.has(value.toLowerCase()) || parsePhrases(value).length === 0) {
        return await setPhrases(ctx, rt, "voice.wakePhrases", "wake", value, false);
    }
    // Aliases are spellings of the old phrase.
    await ctx.saveConfigEdits([
        { path: "voice.wakePhrases", value },
        { path: "voice.wakeAliases", value: undefined },
    ]);
    ctx.addSystemMessage(`Wake phrases: ${value}`);
    const { wakeAliases: _old, ...rest } = ctx.config.voice ?? {};
    const voice: VoiceConfig = { ...rest, wakePhrases: value };
    if (!handsFreeOn(voice)) {
        ctx.addSystemMessage("Once hands-free is on, /voice-always train teaches it your voice.");
        return { kind: "ok" };
    }
    // A training still running was for the old phrase.
    stopWakeTest("cancelled")?.finish();
    return await train(ctx, rt, voice);
};

export const speechDownloadMb = (engine: Engine, rt: VoiceRuntime): number =>
    SPEECH_MODEL.sizeMb + (isSpeechEngineInstalled(engine, rt.root) ? 0 : engine.sizeMb);

// Downloads text-to-speech, which the caller asked about. The error, or null.
export const installSpeech = async (
    ctx: SlashCommandContext,
    rt: VoiceRuntime,
    engine: Engine,
): Promise<string | null> => {
    if (isSpeechInstalled(engine, rt.root)) return null;
    const sink = ctx.streamOutput();
    try {
        const result = await rt.installSpeech(engine, {
            root: rt.root,
            onProgress: (line) => sink.write(line),
        });
        return result.ok ? null : `Text-to-speech install failed: ${result.error}`;
    } finally {
        sink.close();
    }
};

const speechOn = async (
    ctx: SlashCommandContext,
    rt: VoiceRuntime,
): Promise<SlashCommandResult> => {
    const engine = rt.speechEngine();
    if (engine === null) return unsupported();
    if (!isSpeechInstalled(engine, rt.root)) {
        const choice = await ctx.pick({
            title: `Text-to-speech needs ${SPEECH_MODEL.label} and its engine: ${speechDownloadMb(engine, rt)} MB to ${rt.root}. It runs on this machine.`,
            options: [
                {
                    id: "install",
                    label: "Download and turn on",
                    description: "31 languages, English and German among them",
                },
                { id: "cancel", label: "Cancel", description: "nothing is downloaded" },
            ],
            initialId: "install",
        });
        if (choice !== "install") {
            ctx.addSystemMessage("Cancelled. Nothing was downloaded.");
            return { kind: "ok" };
        }
        const failed = await installSpeech(ctx, rt, engine);
        if (failed !== null) return { kind: "error", message: failed };
    }
    const talk = talkPhrasesOf(ctx.config.voice).split(",")[0]!.trim();
    return await save(
        ctx,
        [{ path: "voice.speech", value: true }],
        [
            "Text-to-speech for replies is on.",
            talk.length > 0
                ? `Say "${talk}", then your message: the reply is read aloud in a sentence or three.`
                : "There is no talk phrase yet: /voice-always talk default.",
            "Any key, the wake phrase or the cancel phrase stops the reading.",
        ].join("\n"),
    );
};

export const buildVoiceAlwaysCommand = (rt: VoiceRuntime): SlashCommand => ({
    name: "voice-always",
    description: 'Hands-free voice: say a wake phrase ("hey clanker"), then your message.',
    usage: "/voice-always [on|off|status|train|test|wake|stop|cancel|clear|talk|speech|silence|sound]",
    execute: async (args: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
        const trimmed = args.trim();
        const verb = (trimmed.split(/\s+/)[0] ?? "").toLowerCase();
        const value = trimmed.slice(verb.length).trim();

        switch (verb) {
            case "":
            case "on":
                return await turnOn(ctx, rt);
            case "off":
                stopWakeTest("cancelled")?.finish();
                return await save(
                    ctx,
                    [{ path: "voice.always", value: false }],
                    "Hands-free voice is off. Holding Space still dictates.",
                );
            case "status":
                ctx.addSystemMessage(statusLines(ctx, rt));
                return { kind: "ok" };
            case "test": {
                const sub = value.toLowerCase();
                if (sub === "stop" || (sub === "" && activeWakeTest() !== null)) {
                    return endTest(ctx);
                }
                if (sub !== "")
                    return { kind: "error", message: "Usage: /voice-always test [stop]" };
                return startTest(ctx, rt);
            }
            case "train": {
                const sub = value.toLowerCase();
                const running = activeWakeTest();
                if (running !== null && running.target === null) {
                    return {
                        kind: "error",
                        message: "A wake test is running; /voice-always test ends it.",
                    };
                }
                // The command that started the training reports what it kept.
                if (sub === "stop" || (sub === "" && running !== null)) {
                    if (stopWakeTest() === null)
                        ctx.addSystemMessage("No wake training is running.");
                    return { kind: "ok" };
                }
                if (sub !== "")
                    return { kind: "error", message: "Usage: /voice-always train [stop]" };
                return await train(ctx, rt, ctx.config.voice);
            }
            case "wake":
                return await setWake(ctx, rt, value);
            case "stop":
                return await setPhrases(ctx, rt, "voice.stopPhrases", "stop", value, true);
            case "cancel":
                return await setPhrases(ctx, rt, "voice.cancelPhrases", "cancel", value, true);
            case "clear":
                return await setPhrases(ctx, rt, "voice.clearPhrases", "clear", value, true);
            case "talk":
                return await setPhrases(ctx, rt, "voice.talkPhrases", "talk", value, true);
            case "speech": {
                const on = value.toLowerCase();
                if (on === "" || on === "on") return await speechOn(ctx, rt);
                if (on === "off") {
                    return await save(
                        ctx,
                        [{ path: "voice.speech", value: false }],
                        "Spoken replies are off. The talk phrase now wakes like the wake phrase.",
                    );
                }
                return { kind: "error", message: "Usage: /voice-always speech [on|off]" };
            }
            case "silence": {
                const seconds = Number(value);
                if (
                    value.length === 0 ||
                    !Number.isFinite(seconds) ||
                    seconds < 1 ||
                    seconds > 30
                ) {
                    return { kind: "error", message: "Give the silence in seconds, 1 to 30." };
                }
                return await save(
                    ctx,
                    [{ path: "voice.silenceSeconds", value: seconds }],
                    `Sends after ${seconds}s of silence.`,
                );
            }
            case "sound": {
                const on = value.toLowerCase();
                if (on !== "on" && on !== "off") {
                    return { kind: "error", message: "Usage: /voice-always sound on|off" };
                }
                return await save(
                    ctx,
                    [{ path: "voice.wakeSound", value: on === "on" }],
                    `Wake sound ${on}.`,
                );
            }
            default:
                return {
                    kind: "error",
                    message: `Unknown subcommand \`${verb}\`. Usage: ${USAGE}`,
                };
        }
    },
});

export const VoiceAlwaysCommand = buildVoiceAlwaysCommand(defaultVoiceRuntime);
