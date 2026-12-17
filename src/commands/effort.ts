import type { ReasoningEffort } from "../config/index.ts";
import type {
    PickerOption,
    SlashCommand,
    SlashCommandContext,
    SlashCommandResult,
} from "./types.ts";

const LEVELS: readonly ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];

const DESCRIPTIONS: Readonly<Record<ReasoningEffort | "auto", string>> = {
    low: "Fastest and cheapest. For simple, well-scoped steps.",
    medium: "Balanced speed and depth.",
    high: "Thinks more and verifies more. Ye's default on Claude.",
    xhigh: "Deeper reasoning for hard problems. Runs as high on models without it.",
    max: "The deepest level. This session only.",
    auto: "Clear the saved level and use each provider's default.",
};

// Providers whose adapters send a level; the others ignore it.
const READS_EFFORT: ReadonlySet<string> = new Set(["anthropic", "dario", "openai", "dario-openai"]);

const isLevel = (s: string): s is ReasoningEffort => (LEVELS as readonly string[]).includes(s);

const current = (ctx: SlashCommandContext): string =>
    ctx.getSessionEffort() ?? ctx.config.defaultModel.effort ?? "auto";

const providerNote = (ctx: SlashCommandContext): string =>
    READS_EFFORT.has(ctx.providerId)
        ? ""
        : ` ${ctx.providerId} does not use an effort level; it applies on anthropic, dario, openai and dario-openai.`;

const apply = async (
    level: ReasoningEffort | "auto",
    ctx: SlashCommandContext,
): Promise<SlashCommandResult> => {
    // Claude Code's rule: max is never saved, so a new session does not start
    // at the most expensive level by accident.
    if (level === "max") {
        ctx.setSessionEffort("max");
        ctx.addSystemMessage(`Effort → max for this session.${providerNote(ctx)}`);
        return { kind: "ok" };
    }
    ctx.setSessionEffort(undefined);
    try {
        await ctx.saveConfigEdits([
            { path: "defaultModel.effort", value: level === "auto" ? undefined : level },
        ]);
    } catch (e) {
        return { kind: "error", message: e instanceof Error ? e.message : String(e) };
    }
    ctx.addSystemMessage(
        level === "auto"
            ? `Effort → auto: each provider's default.${providerNote(ctx)}`
            : `Effort → ${level}, saved as the default.${providerNote(ctx)}`,
    );
    return { kind: "ok" };
};

export const EffortCommand: SlashCommand = {
    name: "effort",
    description: "Show or set the reasoning effort (low, medium, high, xhigh, max, auto).",
    usage: "/effort [low|medium|high|xhigh|max|auto|status]",
    execute: async (args: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
        const arg = args.trim().toLowerCase();
        if (arg === "status") {
            const session = ctx.getSessionEffort() !== undefined ? " (this session)" : "";
            ctx.addSystemMessage(
                `Effort: ${current(ctx)}${session}. Put ultrathink in a prompt to raise that one to xhigh.${providerNote(ctx)}`,
            );
            return { kind: "ok" };
        }
        if (arg.length === 0) {
            const options: PickerOption[] = [...LEVELS, "auto" as const].map((id) => ({
                id,
                label: id,
                description: DESCRIPTIONS[id],
            }));
            const choice = await ctx.pick({
                title: `Effort (currently: ${current(ctx)})`,
                options,
                initialId: current(ctx),
            });
            if (choice === null) return { kind: "ok" };
            return apply(choice === "auto" || !isLevel(choice) ? "auto" : choice, ctx);
        }
        if (arg !== "auto" && !isLevel(arg)) {
            return {
                kind: "error",
                message: `Unknown effort "${arg}". Valid: ${[...LEVELS, "auto", "status"].join(", ")}.`,
            };
        }
        return apply(arg, ctx);
    },
};
