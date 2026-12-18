import type { ConfigEdit } from "../config/edit.ts";
import { DEFAULT_VOICE_MODEL, modelFor } from "../voice/catalogue.ts";
import { configuredModel } from "../voice/index.ts";
import {
    DEFAULT_SILENCE_SECONDS,
    DEFAULT_WAKE_PHRASES,
    cancelPhrasesOf,
    parsePhrases,
} from "../voice/wake.ts";
import type { SlashCommand, SlashCommandContext, SlashCommandResult } from "./types.ts";
import { defaultVoiceRuntime, installIfMissing, unsupported, type VoiceRuntime } from "./voice.ts";

const USAGE =
    "/voice-always [on|off|status] · wake <phrases> · stop <phrases|none> · cancel <phrases|none|default> · silence <seconds> · sound on|off";
const NONE = new Set(["none", "clear", "off", "-"]);

const statusLines = (ctx: SlashCommandContext): string => {
    const voice = ctx.config.voice;
    const model = configuredModel(ctx.config);
    const on = voice?.always === true && voice.enabled === true;
    return [
        `Hands-free voice ${on ? "on" : "off"}`,
        `  wake     ${voice?.wakePhrases ?? DEFAULT_WAKE_PHRASES}`,
        `  stop     ${voice?.stopPhrases || "none"}`,
        `  cancel   ${cancelPhrasesOf(voice) || "none"}${voice?.cancelPhrases === undefined ? " (follows the wake phrases)" : ""}`,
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

const setPhrases = async (
    ctx: SlashCommandContext,
    path: "voice.wakePhrases" | "voice.stopPhrases" | "voice.cancelPhrases",
    what: string,
    value: string,
    canClear: boolean,
): Promise<SlashCommandResult> => {
    if (value.length === 0) {
        ctx.addSystemMessage(statusLines(ctx));
        return { kind: "ok" };
    }
    if (path === "voice.cancelPhrases" && value.toLowerCase() === "default") {
        return await save(
            ctx,
            [{ path, value: undefined }],
            "Cancel phrases follow the wake phrases again.",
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
            "/voice-always off turns it off; /voice-always status shows the phrases.",
        ].join("\n"),
    );
};

export const buildVoiceAlwaysCommand = (rt: VoiceRuntime): SlashCommand => ({
    name: "voice-always",
    description: 'Hands-free voice: say a wake phrase ("hey clanker"), then your message.',
    usage: "/voice-always [on|off|status|wake|stop|cancel|silence|sound]",
    execute: async (args: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
        const trimmed = args.trim();
        const verb = (trimmed.split(/\s+/)[0] ?? "").toLowerCase();
        const value = trimmed.slice(verb.length).trim();

        switch (verb) {
            case "":
            case "on":
                return await turnOn(ctx, rt);
            case "off":
                return await save(
                    ctx,
                    [{ path: "voice.always", value: false }],
                    "Hands-free voice is off. Holding Space still dictates.",
                );
            case "status":
                ctx.addSystemMessage(statusLines(ctx));
                return { kind: "ok" };
            case "wake":
                return await setPhrases(ctx, "voice.wakePhrases", "wake", value, false);
            case "stop":
                return await setPhrases(ctx, "voice.stopPhrases", "stop", value, true);
            case "cancel":
                return await setPhrases(ctx, "voice.cancelPhrases", "cancel", value, true);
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
