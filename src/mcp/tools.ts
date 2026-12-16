import { imageDir, prepareImage } from "../images/prepare.ts";
import type { ImageToolValue } from "../images/types.ts";
import type { ToolContext, ToolResult } from "../tools/types.ts";
import type { McpCallResult, McpContentBlock, McpToolInfo } from "./client.ts";

// Claude Code's naming, so permission rules, hooks and habits carry over:
// mcp__<server>__<tool>, every character outside [A-Za-z0-9_-] replaced by _.
export const normalizeName = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, "_");

export const mcpToolName = (server: string, tool: string): string =>
    `mcp__${normalizeName(server)}__${normalizeName(tool)}`;

export const isMcpToolName = (name: string): boolean => name.startsWith("mcp__");

// Every provider accepts at least this. OpenAI caps tool names at 64.
export const MAX_TOOL_NAME = 64;

// Claude Code's cap on one tool's description; a server that ships pages of
// prose in every description otherwise spends the context on every turn.
const MAX_DESCRIPTION = 2048;

// Claude Code's MAX_MCP_OUTPUT_TOKENS default, 25k tokens, at the shapers'
// chars/4 estimate.
export const MAX_OUTPUT_CHARS = 100_000;

export const toolDescription = (server: string, info: McpToolInfo): string => {
    const text = (info.description ?? info.annotations?.title ?? info.title ?? "").trim();
    const capped = text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION)}…` : text;
    return capped.length > 0 ? `${capped}\n\n(MCP server: ${server})` : `MCP tool from ${server}.`;
};

export const toolSchema = (info: McpToolInfo): object => {
    const raw = info.inputSchema;
    if (typeof raw !== "object" || raw === null || (raw as { type?: unknown }).type !== "object") {
        return { type: "object", properties: {} };
    }
    const { $schema: _drop, ...rest } = raw as Record<string, unknown>;
    return { properties: {}, ...rest };
};

const blockText = (block: McpContentBlock): string | null => {
    switch (block.type) {
        case "text":
            return block.text ?? "";
        case "resource": {
            const r = block.resource;
            if (r?.text !== undefined) return r.text;
            return `[resource ${r?.uri ?? ""}${r?.mimeType ? ` (${r.mimeType})` : ""}, binary content not shown]`;
        }
        case "resource_link":
            return `[resource link: ${block.name ? `${block.name} ` : ""}${block.uri ?? ""}]`;
        case "audio":
            return "[audio content not shown]";
        default:
            return null;
    }
};

const capOutput = (text: string): string =>
    text.length > MAX_OUTPUT_CHARS
        ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n… truncated ${text.length - MAX_OUTPUT_CHARS} chars of MCP output`
        : text;

export const resultText = (result: McpCallResult): string => {
    const parts: string[] = [];
    for (const block of result.content ?? []) {
        const text = blockText(block);
        if (text !== null) parts.push(text);
    }
    if (parts.length === 0 && result.structuredContent !== undefined) {
        parts.push(JSON.stringify(result.structuredContent));
    }
    return parts.join("\n");
};

// The model sees text, plus the first image when the tool returned one; Ye's
// image path carries one image per tool result.
export const toToolResult = async (
    result: McpCallResult,
    ctx: Pick<ToolContext, "projectId" | "sessionId">,
    source: string,
): Promise<ToolResult> => {
    const text = capOutput(resultText(result));
    if (result.isError === true) {
        return { ok: false, error: text.length > 0 ? text : "the MCP tool reported an error" };
    }
    const images = (result.content ?? []).filter(
        (b) => b.type === "image" && typeof b.data === "string",
    );
    const first = images[0];
    if (first?.data === undefined)
        return { ok: true, value: text.length > 0 ? text : "(no output)" };
    const prepared = await prepareImage(Buffer.from(first.data, "base64"), {
        dir: imageDir(ctx.projectId, ctx.sessionId),
        source,
    });
    const extra = images.length > 1 ? `\n[${images.length - 1} more image(s) not shown]` : "";
    if (!prepared.ok) {
        return { ok: true, value: `${text}\n[image not shown: ${prepared.error}]${extra}`.trim() };
    }
    const value: ImageToolValue = {
        kind: "image",
        text: `${text}${extra}`.trim() || `[image from ${source}]`,
        image: prepared.ref,
    };
    return { ok: true, value };
};
