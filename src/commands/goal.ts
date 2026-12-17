import { goalDirective, parseGoalArgs } from "../pipeline/goal.ts";
import type { SlashCommand, SlashCommandContext, SlashCommandResult } from "./types.ts";

export const GoalCommand: SlashCommand = {
    name: "goal",
    description:
        "Keep working until a condition holds: a separate model checks it each time the chain stops.",
    usage: "/goal [<condition>|clear]",
    startsTurn: (args) => parseGoalArgs(args).kind === "set",
    execute: (args: string, ctx: SlashCommandContext): SlashCommandResult => {
        const cmd = parseGoalArgs(args);
        switch (cmd.kind) {
            case "error":
                return { kind: "error", message: cmd.message };
            case "status":
                ctx.addSystemMessage(ctx.goalStatus());
                return { kind: "ok" };
            case "clear": {
                const cleared = ctx.clearGoal();
                ctx.addSystemMessage(
                    cleared === null ? "No goal set." : `Goal cleared: ${cleared}`,
                );
                return { kind: "ok" };
            }
            case "set":
                ctx.setGoal(cmd.condition);
                ctx.sendHiddenPrompt(goalDirective(cmd.condition));
                return { kind: "ok" };
        }
    },
};
