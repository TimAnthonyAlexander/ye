import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";

interface SendMessageArgs {
    readonly to: string;
    readonly message: string;
    readonly summary?: string;
}

const execute = async (rawArgs: unknown, ctx: ToolContext): Promise<ToolResult<string>> => {
    const v = validateArgs<SendMessageArgs>(rawArgs, SendMessageTool.schema);
    if (!v.ok) return v;

    const parent = ctx.subagentContext;
    if (!parent) {
        return {
            ok: false,
            error: "SendMessage is not available in this context (recursion guard).",
        };
    }

    // Lazy for the same reason as Read's: a static import of the subagent
    // manager from a tool module closes the registry → tool import cycle.
    const { getBackgroundSubagentManager } = await import("../../subagents/background.ts");
    const result = getBackgroundSubagentManager(ctx.sessionId).message(
        v.value.to,
        v.value.message,
        {
            parentProjectId: parent.projectId,
            parentProjectRoot: parent.projectRoot,
            parentSessionId: parent.parentSessionId,
            contextWindow: parent.contextWindow,
            config: parent.config,
            provider: parent.provider,
            signal: ctx.signal,
        },
    );
    if (!result.ok) return result;

    const { id } = result.task;
    if (result.kind === "queued") {
        return {
            ok: true,
            value:
                `Message queued for ${id}, which is still running. It reads it at the start of its next turn. ` +
                `Its result is delivered to you automatically in a <system-reminder> when it finishes; END YOUR TURN if you have nothing else to do.`,
        };
    }
    return {
        ok: true,
        value:
            `${id} had finished and is now resumed with your message, keeping its earlier conversation. ` +
            `It runs in the background as before: its new result is delivered to you automatically in a <system-reminder> when it finishes. ` +
            `If you have no other work to do right now, END YOUR TURN — you will be woken.`,
    };
};

export const SendMessageTool: Tool = {
    name: "SendMessage",
    description:
        "Send a message to a background subagent you started with Task, by its id (subagent-N) or, " +
        "when only one subagent has that kind, by its kind. A running subagent reads it at the start " +
        "of its next turn. A subagent that already COMPLETED is resumed: it continues from its own " +
        "earlier conversation with your message as the next prompt, under the same id, and its new " +
        "result is delivered to you like the first one. Use this for a follow-up question or a " +
        "correction instead of starting a fresh subagent that would have to redo the work. A failed " +
        "or stopped subagent cannot be resumed, and the subagent's total turn budget still applies.",
    annotations: { readOnlyHint: false },
    schema: {
        type: "object",
        required: ["to", "message"],
        properties: {
            to: { type: "string", description: "Subagent id (subagent-N) or unique kind." },
            message: { type: "string" },
            summary: {
                type: "string",
                description: "Optional 5-10 word preview of the message.",
            },
        },
    },
    execute,
};
