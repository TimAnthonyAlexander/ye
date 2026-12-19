import type { McpSkippedServer } from "../mcp/config.ts";
import {
    mcpStatus,
    reconnectMcp,
    refreshMcp,
    waitForMcp,
    type McpServerStatus,
} from "../mcp/index.ts";
import type { SlashCommand } from "./types.ts";

const USAGE = "/mcp · /mcp reconnect [name]";

const SOURCE: Readonly<Record<McpServerStatus["source"], string>> = {
    ye: "~/.ye/config.json",
    "claude-user": "~/.claude.json",
    "claude-local": "~/.claude.json (this project)",
    "claude-project": ".mcp.json",
};

const PREFIX = "  ";
const DETAIL = "      ";

export const mcpLines = (
    servers: readonly McpServerStatus[],
    skipped: readonly McpSkippedServer[],
): readonly string[] => {
    if (servers.length === 0 && skipped.length === 0) {
        return [
            "MCP servers",
            "  none configured",
            "  Ye reads `mcpServers` from ~/.ye/config.json, ~/.claude.json (user and project scope) and an approved .mcp.json.",
        ];
    }
    const lines = ["MCP servers"];
    for (const s of servers) {
        const state =
            s.state === "connected"
                ? `connected · ${s.tools.length} tool${s.tools.length === 1 ? "" : "s"}`
                : s.state;
        const version = s.serverVersion ? ` · v${s.serverVersion}` : "";
        lines.push(
            `${PREFIX}${s.name} · ${s.transport} · ${state}${version} · ${SOURCE[s.source]}`,
        );
        if (s.error !== undefined && s.state !== "connected") lines.push(`${DETAIL}${s.error}`);
        if (s.state === "disconnected")
            lines.push(`${DETAIL}the next call to one of its tools reconnects`);
        for (const t of s.skippedTools) lines.push(`${DETAIL}skipped ${t}`);
    }
    for (const s of skipped) {
        lines.push(`${PREFIX}${s.name} · not started · ${s.reason} · ${SOURCE[s.source]}`);
    }
    lines.push(`  ${USAGE}`);
    return lines;
};

export const McpCommand: SlashCommand = {
    name: "mcp",
    description: "MCP servers and their state",
    usage: USAGE,
    async execute(args, ctx) {
        const words = args
            .trim()
            .split(/\s+/)
            .filter((w) => w.length > 0);
        if (words.length === 0) {
            refreshMcp();
            await waitForMcp();
            const { servers, skipped } = mcpStatus();
            ctx.addSystemMessage(mcpLines(servers, skipped).join("\n"));
            return { kind: "ok" };
        }
        if (words[0] !== "reconnect" || words.length > 2) {
            return { kind: "error", message: `Usage: ${USAGE}` };
        }
        const name = words[1];
        if (name !== undefined && !mcpStatus().servers.some((s) => s.name === name)) {
            return { kind: "error", message: `No MCP server named \`${name}\`.` };
        }
        await reconnectMcp(name);
        const { servers, skipped } = mcpStatus();
        ctx.addSystemMessage(mcpLines(servers, skipped).join("\n"));
        return { kind: "ok" };
    },
};
