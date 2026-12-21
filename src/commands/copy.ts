import { clipboardTool, writeClipboard } from "../ui/clipboard.ts";
import type { SlashCommand, SlashCommandContext, SlashCommandResult } from "./types.ts";

export const CopyCommand: SlashCommand = {
    name: "copy",
    description: "Copy the last assistant message to the system clipboard.",
    waitsForReply: true,
    execute: async (_args: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
        const text = ctx.getLastAssistantText();
        if (text === null || text.length === 0) {
            return { kind: "error", message: "Nothing to copy — no assistant message yet." };
        }
        const tool = clipboardTool();
        if (!tool) {
            return {
                kind: "error",
                message: `Clipboard not supported on platform ${process.platform}.`,
            };
        }
        try {
            await writeClipboard(text, tool);
        } catch (e) {
            const detail = e instanceof Error ? e.message : String(e);
            return { kind: "error", message: `Copy failed (${tool.label}): ${detail}` };
        }
        const charCount = text.length;
        ctx.addSystemMessage(
            `Copied last assistant message to clipboard (${charCount} character${
                charCount === 1 ? "" : "s"
            }).`,
        );
        return { kind: "ok" };
    },
};
