import { effectiveSettings } from "../config/detect.ts";
import { planHeadroomLines } from "../dario/usage.ts";
import { getMonitorManager } from "../monitors/index.ts";
import { scheduledWakeupSummary } from "../pipeline/scheduledWakeup.ts";
import { estimateTokens } from "../pipeline/shapers/tokens.ts";
import { runningMonitorSummary } from "./monitors.ts";
import type { SlashCommand, SlashCommandContext, SlashCommandResult } from "./types.ts";

const row = (label: string, value: string): string => `  ${label.padEnd(17)}${value}`;

export const StatusCommand: SlashCommand = {
    name: "status",
    description: "Show provider, model, mode, session, and context usage.",
    execute: async (_args: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
        const plan = await planHeadroomLines(ctx.config, ctx.providerId);
        const used = estimateTokens(ctx.getHistory());
        const pct = ctx.contextWindow > 0 ? Math.round((used / ctx.contextWindow) * 100) : 0;
        const bg = ctx.getBackgroundTaskCount();
        ctx.addSystemMessage(
            [
                "Status",
                row("provider", ctx.providerId),
                row("model", ctx.model),
                row("mode", ctx.mode),
                row("session", ctx.sessionId),
                row("cwd", ctx.cwd),
                row("context", `${used} / ${ctx.contextWindow} tokens (${pct}%)`),
                row("background", bg === 0 ? "none" : `${bg} running`),
                row("monitors", runningMonitorSummary(getMonitorManager(ctx.sessionId).list())),
                row("wakeup", scheduledWakeupSummary(ctx.sessionId)),
                ...effectiveSettings(ctx.config, ctx.projectRoot).map((entry) =>
                    row(entry.key, entry.origin ? `${entry.value} (${entry.origin})` : entry.value),
                ),
                ...(plan.length > 0 ? ["", ...plan] : []),
            ].join("\n"),
        );
        return { kind: "ok" };
    },
};
