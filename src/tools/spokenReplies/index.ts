import { setSpokenMode } from "../../voice/spokenMode.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";

interface SpokenRepliesArgs {
    readonly on: boolean;
}

export const SpokenRepliesTool: Tool<SpokenRepliesArgs, string> = {
    name: "SpokenReplies",
    description: [
        "Turns spoken replies on or off for the rest of this conversation. Off by default.",
        'While on, every message the user speaks hands-free (starting with their wake phrase, e.g. "hey clanker") gets your final reply read aloud in a sentence or three, as if they had said their talk phrase. Typed messages are never read aloud.',
        'Call it only when the user asks, e.g. "talk back to me from now on" (on: true) or "stop reading your replies" (on: false).',
    ].join("\n"),
    schema: {
        type: "object",
        properties: {
            on: {
                type: "boolean",
                description: "true to turn spoken replies on, false to turn them off",
            },
        },
        required: ["on"],
        additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    execute: async (args: SpokenRepliesArgs, ctx: ToolContext): Promise<ToolResult<string>> => {
        // Only the main chat is spoken to; a subagent's calls have no
        // subagentContext of their own.
        if (ctx.subagentContext === undefined) {
            return {
                ok: false,
                error: "SpokenReplies is only available in the main conversation.",
            };
        }
        setSpokenMode(args.on);
        return {
            ok: true,
            value: args.on
                ? "Spoken replies are on: the reply to every hands-free message is read aloud until turned off or the chat is cleared."
                : "Spoken replies are off: only messages started with the talk phrase are read aloud.",
        };
    },
};
