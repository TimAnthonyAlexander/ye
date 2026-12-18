import type { PermissionMode } from "../config/index.ts";
import type {
    PickerOption,
    SlashCommand,
    SlashCommandContext,
    SlashCommandResult,
} from "./types.ts";

const MODES: readonly PermissionMode[] = ["AUTO", "PLAN", "NORMAL"];

const isPermissionMode = (value: string): value is PermissionMode =>
    (MODES as readonly string[]).includes(value);

const MODE_DESCRIPTIONS: Readonly<Record<PermissionMode, string>> = {
    AUTO: "Default. Runs tools without asking, except risky shell commands.",
    PLAN: "Read-only. Explores and proposes a plan before changing anything.",
    NORMAL: "Asks before every edit and command.",
};

const buildOptions = (): readonly PickerOption[] =>
    MODES.map((m) => ({ id: m, label: m, description: MODE_DESCRIPTIONS[m] }));

const applyChoice = (next: PermissionMode, ctx: SlashCommandContext): SlashCommandResult => {
    if (next === ctx.mode) {
        ctx.addSystemMessage(`Already in ${next} mode.`);
        return { kind: "ok" };
    }
    ctx.setMode(next);
    ctx.addSystemMessage(`Mode → ${next}.`);
    return { kind: "ok" };
};

export const ModeCommand: SlashCommand = {
    name: "mode",
    description: "Switch permission mode. Same as Shift+Tab.",
    usage: "/mode [<AUTO|PLAN|NORMAL>]",
    execute: async (args: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
        const arg = args.trim().toUpperCase();
        if (arg.length === 0) {
            const choice = await ctx.pick({
                title: "Switch permission mode",
                options: buildOptions(),
                initialId: ctx.mode,
            });
            if (!choice) return { kind: "ok" };
            if (!isPermissionMode(choice)) {
                return { kind: "error", message: `Unknown mode "${choice}".` };
            }
            return applyChoice(choice, ctx);
        }
        if (!isPermissionMode(arg)) {
            return {
                kind: "error",
                message: `Unknown mode "${arg}". Valid: ${MODES.join(", ")}.`,
            };
        }
        return applyChoice(arg, ctx);
    },
};
