import { statSync } from "node:fs";
import type { Tool, ToolContext, ToolResult } from "../tools/types.ts";
import { McpClient, McpClosedError, type McpToolInfo } from "./client.ts";
import {
    defaultMcpPaths,
    loadMcpConfig,
    type McpConfigResult,
    type McpServerSpec,
    type McpSkippedServer,
} from "./config.ts";
import { createTransport, StdioTransport, type Transport } from "./transport.ts";
import { MAX_TOOL_NAME, mcpToolName, toolDescription, toolSchema, toToolResult } from "./tools.ts";

// Claude Code's env knobs, so a value tuned for Claude applies here too.
const envMs = (name: string): number | undefined => {
    const n = Number(process.env[name]);
    return Number.isFinite(n) && n > 0 ? n : undefined;
};
const connectTimeoutMs = (): number => envMs("MCP_TIMEOUT") ?? 30_000;
const toolTimeoutMs = (): number | undefined => envMs("MCP_TOOL_TIMEOUT");

const MAX_INSTRUCTIONS = 8000;

// connected: tools listed and callable. disconnected: was connected, the link
// dropped (a crashed stdio server, an expired HTTP session); its tools stay
// advertised and the next call reconnects. failed: never came up.
export type McpServerState = "connecting" | "connected" | "disconnected" | "failed";

export interface McpServerStatus {
    readonly name: string;
    readonly source: McpServerSpec["source"];
    readonly transport: McpServerSpec["transport"]["type"];
    readonly state: McpServerState;
    readonly error?: string;
    readonly tools: readonly string[];
    readonly skippedTools: readonly string[];
    readonly serverVersion?: string;
}

interface Entry {
    readonly spec: McpServerSpec;
    state: McpServerState;
    error?: string;
    client?: McpClient;
    transport?: Transport;
    infos: readonly McpToolInfo[];
    tools: readonly Tool[];
    skippedTools: readonly string[];
    instructions?: string;
    serverVersion?: string;
    ready: Promise<void>;
    connecting?: Promise<void>;
}

let root: string | undefined;
let entries = new Map<string, Entry>();
let skipped: readonly McpSkippedServer[] = [];
let toolsByName = new Map<string, Tool>();
let exitHookInstalled = false;

type Loader = (root: string) => McpConfigResult;
type Stamp = () => string;
let loader: Loader = loadMcpConfig;
let stamp: Stamp = () => "";
let lastStamp = "";

// The mtimes of every file a server can be configured in. A change means the
// user (or the model, through `claude mcp add`) edited one, so the next turn
// re-reads them instead of waiting for a restart.
const configStamp = (projectRoot: string): Stamp => {
    const p = defaultMcpPaths(projectRoot);
    const files = [p.yeConfig, p.claudeJson, ...p.claudeSettings, p.projectMcpJson];
    return () =>
        files
            .map((f) => {
                try {
                    return String(statSync(f).mtimeMs);
                } catch {
                    return "-";
                }
            })
            .join(":");
};

// Tools go first in every request, so their order is part of the prompt-cache
// prefix. Servers list in config order, but a server may list its own tools in
// a different order on each connection (Peekaboo does), which made every new
// process rewrite the whole cache. Sorted by name, the list is the same each time.
const rebuild = (): void => {
    const next = new Map<string, Tool>();
    for (const entry of entries.values()) {
        if (entry.state !== "connected" && entry.state !== "disconnected") continue;
        const sorted = [...entry.tools].sort((a, b) =>
            a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
        );
        for (const tool of sorted) if (!next.has(tool.name)) next.set(tool.name, tool);
    }
    toolsByName = next;
};

const message = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const buildTools = (entry: Entry, infos: readonly McpToolInfo[]): void => {
    const tools: Tool[] = [];
    const skippedTools: string[] = [];
    const taken = new Set<string>();
    for (const info of infos) {
        const name = mcpToolName(entry.spec.name, info.name);
        if (name.length > MAX_TOOL_NAME) {
            skippedTools.push(`${info.name} (name over ${MAX_TOOL_NAME} chars)`);
            continue;
        }
        if (taken.has(name)) {
            skippedTools.push(`${info.name} (same name as another tool after normalizing)`);
            continue;
        }
        taken.add(name);
        tools.push({
            name,
            description: toolDescription(entry.spec.name, info),
            schema: toolSchema(info),
            strict: false,
            annotations: {
                readOnlyHint: info.annotations?.readOnlyHint === true,
                destructive: info.annotations?.destructiveHint === true,
            },
            execute: (args, ctx) => callTool(entry, info.name, name, args, ctx),
        });
    }
    entry.infos = infos;
    entry.tools = tools;
    entry.skippedTools = skippedTools;
};

const connect = (entry: Entry): Promise<void> => {
    if (entry.connecting) return entry.connecting;
    const run = async (): Promise<void> => {
        const old = entry.client;
        entry.client = undefined;
        if (old) await old.close().catch(() => undefined);
        if (entry.state !== "disconnected") entry.state = "connecting";
        const transport = createTransport(entry.spec.transport, root ?? process.cwd());
        const client: McpClient = new McpClient(transport, {
            onToolsChanged: () => {
                void client
                    .listTools(connectTimeoutMs())
                    .then((infos) => {
                        if (entry.client !== client) return;
                        buildTools(entry, infos);
                        rebuild();
                    })
                    .catch(() => undefined);
            },
            onClose: (reason) => {
                if (entry.client !== client) return;
                entry.state = entry.state === "connected" ? "disconnected" : "failed";
                entry.error = reason;
                rebuild();
            },
        });
        entry.transport = transport;
        try {
            const init = await client.connect(connectTimeoutMs());
            const infos = await client.listTools(connectTimeoutMs());
            if (entries.get(entry.spec.name) !== entry) {
                await client.close().catch(() => undefined);
                return;
            }
            entry.client = client;
            entry.state = "connected";
            delete entry.error;
            const instructions = init.instructions?.trim();
            if (instructions) entry.instructions = instructions.slice(0, MAX_INSTRUCTIONS);
            else delete entry.instructions;
            if (init.serverInfo?.version) entry.serverVersion = init.serverInfo.version;
            buildTools(entry, infos);
        } catch (error) {
            await client.close().catch(() => undefined);
            entry.state = entry.tools.length > 0 ? "disconnected" : "failed";
            entry.error = message(error);
        }
        rebuild();
    };
    entry.connecting = run().finally(() => {
        delete entry.connecting;
    });
    return entry.connecting;
};

const callTool = async (
    entry: Entry,
    remoteName: string,
    fullName: string,
    args: unknown,
    ctx: ToolContext,
): Promise<ToolResult> => {
    if (entry.state !== "connected" || !entry.client || entry.client.closed) {
        await connect(entry);
    }
    const client = entry.client;
    if (entry.state !== "connected" || !client) {
        return {
            ok: false,
            error: `MCP server "${entry.spec.name}" is not connected: ${entry.error ?? "unknown reason"}`,
        };
    }
    const timeoutMs = toolTimeoutMs();
    try {
        const result = await client.callTool(remoteName, args, {
            signal: ctx.signal,
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
            onProgress: (progress, total, note) => {
                const count = total !== undefined ? `${progress}/${total}` : String(progress);
                ctx.emitProgress?.([note ? `${note} (${count})` : count]);
            },
        });
        return await toToolResult(result, ctx, fullName);
    } catch (error) {
        // Not retried: the server may already have run the call before the
        // link dropped, and a tool that posts or writes must not run twice.
        if (error instanceof McpClosedError) {
            return {
                ok: false,
                error: `the connection to MCP server "${entry.spec.name}" dropped during the call (${error.message}); it may or may not have run. The next call reconnects.`,
            };
        }
        return { ok: false, error: message(error) };
    }
};

const killStdioChildren = (): void => {
    for (const entry of entries.values()) {
        if (entry.transport instanceof StdioTransport) entry.transport.killNow();
    }
};

const startEntry = (spec: McpServerSpec): Entry => {
    const entry: Entry = {
        spec,
        state: "connecting",
        infos: [],
        tools: [],
        skippedTools: [],
        ready: Promise.resolve(),
    };
    entries.set(spec.name, entry);
    entry.ready = connect(entry);
    return entry;
};

const stopEntry = (entry: Entry): void => {
    const client = entry.client;
    delete entry.client;
    entry.state = "failed";
    entry.error = "removed from config";
    void client?.close().catch(() => undefined);
};

const sameTransport = (a: McpServerSpec, b: McpServerSpec): boolean =>
    JSON.stringify(a.transport) === JSON.stringify(b.transport);

// Keeps every server whose transport is unchanged, so a config edit never
// drops a working connection; starts new and changed ones, stops removed ones.
const applyConfig = (config: McpConfigResult): readonly string[] => {
    skipped = config.skipped;
    const previous = entries;
    const kept = new Map<string, Entry>();
    for (const spec of config.servers) {
        const old = previous.get(spec.name);
        if (old && sameTransport(old.spec, spec)) kept.set(spec.name, old);
    }
    for (const [name, old] of previous) if (!kept.has(name)) stopEntry(old);
    entries = kept;
    const started: string[] = [];
    for (const spec of config.servers) {
        if (kept.has(spec.name)) continue;
        startEntry(spec);
        started.push(spec.name);
    }
    if (!exitHookInstalled && entries.size > 0) {
        exitHookInstalled = true;
        process.once("exit", killStdioChildren);
    }
    rebuild();
    return started;
};

// Starts every configured server in the background. Tools appear in
// listTools() as each one connects; waitForMcp() lets a turn wait for the
// first round.
export const startMcp = (
    projectRoot: string,
    load: Loader = loadMcpConfig,
    configChanged: Stamp = configStamp(projectRoot),
): void => {
    if (root !== undefined) return;
    root = projectRoot;
    loader = load;
    stamp = configChanged;
    lastStamp = stamp();
    entries = new Map();
    applyConfig(load(projectRoot));
};

// Picks up servers added, changed or removed since launch, without a restart.
// Cheap when nothing changed: one stat per config file. Returns the names of
// the servers it started.
export const refreshMcp = (): readonly string[] => {
    if (root === undefined) return [];
    const now = stamp();
    if (now === lastStamp) return [];
    lastStamp = now;
    return applyConfig(loader(root));
};

export const mcpTools = (): readonly Tool[] => [...toolsByName.values()];

export const getMcpTool = (name: string): Tool | undefined => toolsByName.get(name);

// Resolves once every server has finished its first connection attempt (each
// bounded by MCP_TIMEOUT), or when the signal aborts.
export const waitForMcp = async (signal?: AbortSignal): Promise<void> => {
    const pending = [...entries.values()].filter((e) => e.state === "connecting");
    if (pending.length === 0) return;
    const all = Promise.all(pending.map((e) => e.ready)).then(() => undefined);
    if (!signal) return all;
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
        void all.then(resolve);
    });
};

export const mcpStatus = (): {
    readonly servers: readonly McpServerStatus[];
    readonly skipped: readonly McpSkippedServer[];
} => ({
    servers: [...entries.values()].map((e) => ({
        name: e.spec.name,
        source: e.spec.source,
        transport: e.spec.transport.type,
        state: e.state,
        ...(e.error !== undefined ? { error: e.error } : {}),
        tools: e.tools.map((t) => t.name),
        skippedTools: e.skippedTools,
        ...(e.serverVersion !== undefined ? { serverVersion: e.serverVersion } : {}),
    })),
    skipped,
});

export const mcpInstructions = (): string | null => {
    const sections: string[] = [];
    for (const e of entries.values()) {
        if (!e.instructions || (e.state !== "connected" && e.state !== "disconnected")) continue;
        sections.push(`## ${e.spec.name}\n${e.instructions}`);
    }
    if (sections.length === 0) return null;
    return `# MCP Server Instructions\n\nThe following MCP servers have provided instructions for how to use their tools:\n\n${sections.join("\n\n")}`;
};

export const reconnectMcp = async (name?: string): Promise<readonly string[]> => {
    const targets = [...entries.values()].filter((e) => name === undefined || e.spec.name === name);
    await Promise.all(
        targets.map((e) => {
            e.state = "connecting";
            return connect(e);
        }),
    );
    return targets.map((e) => e.spec.name);
};

export const shutdownMcp = async (): Promise<void> => {
    const all = [...entries.values()];
    await Promise.all(all.map((e) => e.client?.close().catch(() => undefined)));
    for (const e of all) {
        delete e.client;
        e.state = "failed";
        e.error = "shut down";
    }
    toolsByName = new Map();
};

export const resetMcpForTests = async (): Promise<void> => {
    await shutdownMcp();
    root = undefined;
    entries = new Map();
    skipped = [];
    loader = loadMcpConfig;
    stamp = () => "";
    lastStamp = "";
};
