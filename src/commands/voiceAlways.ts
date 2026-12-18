import { homedir } from "node:os";
import { join } from "node:path";
import type { ConfigEdit } from "../config/edit.ts";
import { DEFAULT_VOICE_MODEL, SPEECH_MODEL, modelFor } from "../voice/catalogue.ts";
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
    WakeTest,
    activeWakeTest,
    startWakeTest,
    stopWakeTest,
    summaryLine,
} from "../voice/wakeTest.ts";
import type { SlashCommand, SlashCommandContext, SlashCommandResult } from "./types.ts";
import { defaultVoiceRuntime, installIfMissing, unsupported, type VoiceRuntime } from "./voice.ts";

const USAGE =
    "/voice-always [on|off|status] · test [stop] · wake <phrases> · stop <phrases|none> · cancel <phrases|none|default> · clear <phrases|none|default> · talk <phrases|none|default> · speech on|off · silence <seconds> · sound on|off";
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

const turnOn = async (ctx: SlashCommandContext, rt: VoiceRuntime): Promise<SlashCommandResult> => {
    const engine = rt.engine();
    if (engine === null) return unsupported();
    let model = configuredModel(ctx.config);
    if (!model.streams) {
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
        if (choice !== "switch") {
            ctx.addSystemMessage("Cancelled. Hands-free voice stays off.");
            return { kind: "ok" };
        }
        model = parakeet;
    }
    const failed = await installIfMissing(ctx, engine, model, rt);
    if (failed !== null) return { kind: "error", message: failed };

    const voice = ctx.config.voice;
    const wake = (voice?.wakePhrases ?? DEFAULT_WAKE_PHRASES).split(",")[0]!.trim();
    const cancel = cancelPhrasesOf(voice).split(",")[0]!.trim();
    const clear = clearPhrasesOf(voice).split(",")[0]!.trim();
    const talk = talkPhrasesOf(voice).split(",")[0]!.trim();
    const speech = voice?.speech === true && speechInstalled(rt);
    const silence = voice?.silenceSeconds ?? DEFAULT_SILENCE_SECONDS;
    return await save(
        ctx,
        [
            { path: "voice.enabled", value: true },
            { path: "voice.model", value: model.id },
            { path: "voice.always", value: true },
        ],
        [
            `Hands-free voice is on with ${model.label}. The microphone stays open while Ye runs.`,
            `Say "${wake}", then your message: it sends after ${silence}s of silence.`,
            ...(cancel.length > 0 ? [`Say "${cancel}" to stop a running turn, like Ctrl+C.`] : []),
            ...(clear.length > 0 ? [`Say "${clear}" to clear the chat, like /clear.`] : []),
            speech
                ? talk.length > 0
                    ? `Say "${talk}", then your message, to hear the reply read aloud.`
                    : "Spoken replies are on, but there is no talk phrase: /voice-always talk default."
                : "/voice-always speech adds spoken replies.",
            "/voice-always off turns it off; /voice-always status shows the phrases.",
        ].join("\n"),
    );
};

const shortPath = (path: string): string => {
    const home = homedir();
    return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
};

const endTest = (ctx: SlashCommandContext): SlashCommandResult => {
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
    if (voice?.always !== true || voice.enabled !== true) {
        return { kind: "error", message: "Turn hands-free voice on first: /voice-always on" };
    }
    const wakeText = voice.wakePhrases ?? DEFAULT_WAKE_PHRASES;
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

const speechOn = async (
    ctx: SlashCommandContext,
    rt: VoiceRuntime,
): Promise<SlashCommandResult> => {
    const engine = rt.speechEngine();
    if (engine === null) return unsupported();
    if (!isSpeechInstalled(engine, rt.root)) {
        const size =
            SPEECH_MODEL.sizeMb + (isSpeechEngineInstalled(engine, rt.root) ? 0 : engine.sizeMb);
        const choice = await ctx.pick({
            title: `Spoken replies need ${SPEECH_MODEL.label} and the speech engine: ${size} MB to ${rt.root}. It runs on this machine.`,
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
        const sink = ctx.streamOutput();
        let result;
        try {
            result = await rt.installSpeech(engine, {
                root: rt.root,
                onProgress: (line) => sink.write(line),
            });
        } finally {
            sink.close();
        }
        if (!result.ok) {
            return { kind: "error", message: `Speech install failed: ${result.error}` };
        }
    }
    const talk = talkPhrasesOf(ctx.config.voice).split(",")[0]!.trim();
    return await save(
        ctx,
        [{ path: "voice.speech", value: true }],
        [
            "Spoken replies are on.",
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
    usage: "/voice-always [on|off|status|test|wake|stop|cancel|clear|talk|speech|silence|sound]",
    execute: async (args: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
        const trimmed = args.trim();
        const verb = (trimmed.split(/\s+/)[0] ?? "").toLowerCase();
        const value = trimmed.slice(verb.length).trim();

        switch (verb) {
            case "":
            case "on":
                return await turnOn(ctx, rt);
            case "off":
                stopWakeTest()?.finish();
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
            case "wake":
                return await setPhrases(ctx, rt, "voice.wakePhrases", "wake", value, false);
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
