import type { SlashCommand, SlashCommandContext, SlashCommandResult } from "./types.ts";

export const BtwCommand: SlashCommand = {
    name: "btw",
    description: "Ask a side question. Neither it nor the answer enters the chat.",
    usage: "/btw <question>",
    offTranscript: true,
    execute: (args: string, ctx: SlashCommandContext): SlashCommandResult => {
        const question = args.trim();
        if (question.length === 0) {
            return { kind: "error", message: "Usage: /btw <question>" };
        }
        ctx.askAside(question);
        return { kind: "ok" };
    },
};
