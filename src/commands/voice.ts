import { STT_DIR } from "../storage/paths.ts";
import {
    DEFAULT_VOICE_MODEL,
    VOICE_MODELS,
    engineFor,
    modelFor,
    speechEngineFor,
    type Engine,
    type VoiceModel,
} from "../voice/catalogue.ts";
import { configuredModel } from "../voice/index.ts";
import {
    installSpeech,
    installVoice,
    isEngineInstalled,
    isModelInstalled,
    uninstallVoice,
    type InstallOptions,
    type InstallResult,
} from "../voice/install.ts";
import type { SlashCommand, SlashCommandContext, SlashCommandResult } from "./types.ts";

const USAGE = "/voice · /voice setup · /voice on · /voice off · /voice model · /voice uninstall";
export const HOW = "Hold Space to talk; let go to put the text in the input. Esc cancels.";

export interface VoiceRuntime {
    readonly root: string;
    readonly engine: () => Engine | null;
    readonly install: (
        engine: Engine,
        model: VoiceModel,
        opts: InstallOptions,
    ) => Promise<InstallResult>;
    readonly uninstall: (root: string) => void;
    readonly speechEngine: () => Engine | null;
    readonly installSpeech: (engine: Engine, opts: InstallOptions) => Promise<InstallResult>;
}

export const defaultVoiceRuntime: VoiceRuntime = {
    root: STT_DIR,
    engine: () => engineFor(),
    install: installVoice,
    uninstall: uninstallVoice,
    speechEngine: () => speechEngineFor(),
    installSpeech,
};

export const unsupported = (): SlashCommandResult => ({
    kind: "error",
    message: `Voice dictation runs on macOS and Linux (x64 or arm64). This is ${process.platform}-${process.arch}, and sherpa-onnx's Windows build has no microphone program.`,
});

const downloadSize = (engine: Engine, model: VoiceModel, rt: VoiceRuntime): number =>
    (isModelInstalled(model, rt.root) ? 0 : model.sizeMb) +
    (isEngineInstalled(engine, rt.root) ? 0 : engine.sizeMb);

export const pickModel = async (
    ctx: SlashCommandContext,
    engine: Engine,
    rt: VoiceRuntime,
    title: string,
): Promise<VoiceModel | null> => {
    const current = ctx.config.voice?.model ?? DEFAULT_VOICE_MODEL;
    const picked = await ctx.pick({
        title,
        options: VOICE_MODELS.map((model) => {
            const size = downloadSize(engine, model, rt);
            return {
                id: model.id,
                label: model.label,
                tags: [
                    ...model.pros.map((text) => ({ text, tone: "good" as const })),
                    ...model.cons.map((text) => ({ text, tone: "bad" as const })),
                    ...(model.id === DEFAULT_VOICE_MODEL
                        ? [{ text: "recommended", tone: "plain" as const }]
                        : []),
                    {
                        text: size === 0 ? "installed" : `${size} MB download`,
                        tone: "plain" as const,
                    },
                ],
            };
        }),
        initialId: current,
    });
    return picked === null ? null : (modelFor(picked) ?? null);
};

// The error to report, or null once the engine and the model are on disk.
export const installIfMissing = async (
    ctx: SlashCommandContext,
    engine: Engine,
    model: VoiceModel,
    rt: VoiceRuntime,
): Promise<string | null> => {
    if (isEngineInstalled(engine, rt.root) && isModelInstalled(model, rt.root)) return null;
    const sink = ctx.streamOutput();
    let result: InstallResult;
    try {
        result = await rt.install(engine, model, {
            root: rt.root,
            onProgress: (line) => sink.write(line),
        });
    } finally {
        sink.close();
    }
    return result.ok ? null : `Voice install failed: ${result.error}`;
};

const enable = async (
    ctx: SlashCommandContext,
    engine: Engine,
    model: VoiceModel,
    rt: VoiceRuntime,
): Promise<SlashCommandResult> => {
    const failed = await installIfMissing(ctx, engine, model, rt);
    if (failed !== null) return { kind: "error", message: failed };
    await ctx.saveConfigEdits([
        { path: "voice.enabled", value: true },
        { path: "voice.model", value: model.id },
    ]);
    ctx.addSystemMessage(`Voice dictation is on with ${model.label}. ${HOW}`);
    return { kind: "ok" };
};

const statusLines = (ctx: SlashCommandContext, engine: Engine, rt: VoiceRuntime): string => {
    const model = configuredModel(ctx.config);
    const on = ctx.config.voice?.enabled === true;
    const installed = VOICE_MODELS.filter((m) => isModelInstalled(m, rt.root));
    return [
        `Voice dictation ${on ? "on" : "off"}`,
        `  model      ${model.label}${isModelInstalled(model, rt.root) ? "" : " (not installed)"}`,
        `  engine     ${isEngineInstalled(engine, rt.root) ? engine.archive : "not installed"}`,
        `  installed  ${installed.length > 0 ? installed.map((m) => m.label).join(", ") : "nothing"}`,
        `  location   ${rt.root}`,
        ...(on ? [`  ${HOW}`] : []),
        `  ${USAGE}`,
    ].join("\n");
};

export const buildVoiceCommand = (rt: VoiceRuntime): SlashCommand => ({
    name: "voice",
    description: "Dictate by holding Space: set up, switch model, turn on or off.",
    usage: "/voice [on|off|model|status|uninstall]",
    execute: async (args: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
        const verb = args.trim().toLowerCase();
        const engine = rt.engine();
        if (engine === null) return unsupported();

        if (verb === "status") {
            ctx.addSystemMessage(statusLines(ctx, engine, rt));
            return { kind: "ok" };
        }
        if (verb === "off") {
            await ctx.saveConfigEdits([{ path: "voice.enabled", value: false }]);
            ctx.addSystemMessage("Voice dictation is off. Space is just a space again.");
            return { kind: "ok" };
        }
        if (verb === "uninstall") {
            const choice = await ctx.pick({
                title: `Remove ${rt.root} and everything in it?`,
                options: [
                    { id: "remove", label: "Yes, remove it", description: "engine and models" },
                    { id: "cancel", label: "Cancel", description: "nothing is removed" },
                ],
                initialId: "cancel",
            });
            if (choice !== "remove") {
                ctx.addSystemMessage("Cancelled. Nothing was removed.");
                return { kind: "ok" };
            }
            rt.uninstall(rt.root);
            await ctx.saveConfigEdits([{ path: "voice.enabled", value: false }]);
            ctx.addSystemMessage(`Removed ${rt.root}. Voice dictation is off.`);
            return { kind: "ok" };
        }
        if (verb === "model") {
            const model = await pickModel(
                ctx,
                engine,
                rt,
                "Dictation model (runs locally and free, no audio leaves this machine)",
            );
            if (model === null) return { kind: "ok" };
            return await enable(ctx, engine, model, rt);
        }
        if (verb !== "" && verb !== "on" && verb !== "setup") {
            return { kind: "error", message: `Unknown subcommand \`${verb}\`. Usage: ${USAGE}` };
        }
        if (verb === "" && ctx.config.voice?.enabled === true) {
            ctx.addSystemMessage(
                `${statusLines(ctx, engine, rt)}\n  /voice setup asks about hands-free and text-to-speech again.`,
            );
            return { kind: "ok" };
        }
        // Lazy: the setup reaches /voice-always, which imports this module.
        if (verb !== "on") return await (await import("./voiceSetup.ts")).runVoiceSetup(ctx, rt);

        const model = configuredModel(ctx.config);
        if (isEngineInstalled(engine, rt.root) && isModelInstalled(model, rt.root)) {
            return await enable(ctx, engine, model, rt);
        }
        const picked = await pickModel(
            ctx,
            engine,
            rt,
            `Pick a dictation model. It downloads to ${rt.root} and runs on this machine.`,
        );
        if (picked === null) {
            ctx.addSystemMessage("Cancelled. Nothing was downloaded.");
            return { kind: "ok" };
        }
        return await enable(ctx, engine, picked, rt);
    },
});

export const VoiceCommand = buildVoiceCommand(defaultVoiceRuntime);
