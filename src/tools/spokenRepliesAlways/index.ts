import { saveSpokenMode, setSpokenMode } from "../../voice/spokenMode.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";

interface SpokenRepliesAlwaysArgs {
    readonly on: boolean;
}

export const SpokenRepliesAlwaysTool: Tool<SpokenRepliesAlwaysArgs, string> = {
    name: "SpokenRepliesAlways",
    description: [
        "Turns spoken replies on or off for good: saved to the user's config (voice.speakReplies), so it lasts across /clear and restarts until this tool turns it off again. Off by default.",
        'While on, every message the user speaks hands-free (starting with their wake phrase, e.g. "hey clanker") gets your final reply read aloud in a sentence or three. Typed messages are never read aloud.',
        'Call it only when the user asks for it to stay that way, e.g. "always talk back to me" or "save spoken replies" (on: true), or "stop reading your replies for good" (on: false). For this conversation only, use SpokenReplies. on: false also turns off the session setting.',
    ].join("\n"),
    schema: {
        type: "object",
        properties: {
            on: {
                type: "boolean",
                description: "true to save spoken replies as on, false to turn them off",
            },
        },
        required: ["on"],
        additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    execute: async (
        args: SpokenRepliesAlwaysArgs,
        ctx: ToolContext,
    ): Promise<ToolResult<string>> => {
        if (ctx.subagentContext === undefined) {
            return {
                ok: false,
                error: "SpokenRepliesAlways is only available in the main conversation.",
            };
        }
        if (!args.on) setSpokenMode(false);
        try {
            if (!(await saveSpokenMode(args.on))) {
                return { ok: false, error: "The config cannot be written in this session." };
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return { ok: false, error: `Could not save the config: ${message}` };
        }
        return {
            ok: true,
            value: args.on
                ? "Spoken replies are saved as on: the reply to every hands-free message is read aloud, across /clear and restarts, until turned off with this tool."
                : "Spoken replies are off and saved that way: only messages started with the talk phrase are read aloud.",
        };
    },
};
