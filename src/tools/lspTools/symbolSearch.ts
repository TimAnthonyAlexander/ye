import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
    configuredTargets,
    getClient,
    isLspEnabled,
    type LanguageServerTarget,
} from "../../lsp/manager.ts";
import { languageForPath } from "../../lsp/languages.ts";
import type { LspClient } from "../../lsp/client.ts";
import {
    PROJECT_READY_TIMEOUT_MS,
    waitForProject,
    workspaceSymbols,
    type LspSymbol,
} from "../../lsp/queries.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";
import {
    attr,
    byLocation,
    MAX_ENTRIES,
    startFailureMessage,
    toDisplay,
    truncate,
    unavailableMessage,
} from "./shared.ts";

const WARMUP_DIRS = ["src", "lib", "app", "."];

// The file must belong to the SAME server, or a mixed repo opens a .ts document
// against gopls.
const findWarmupFile = (root: string, configKey: string): string | undefined => {
    for (const dir of WARMUP_DIRS) {
        let entries: readonly string[];
        try {
            entries = readdirSync(join(root, dir));
        } catch {
            continue;
        }
        for (const entry of entries) {
            const path = join(root, dir, entry);
            if (languageForPath(path)?.configKeys.includes(configKey) === true) return path;
        }
    }
    return undefined;
};

// The warmup document must be opened on EVERY call, not once per client. It is
// closed again below so the server's copy cannot go stale, and a server with no
// open document discards the project — so a "we already warmed this client"
// shortcut makes the very next query fail outright.
const warmupSymbols = async (
    client: LspClient,
    query: string,
    root: string,
    target: LanguageServerTarget,
): Promise<readonly LspSymbol[]> => {
    const path = findWarmupFile(root, target.configKey);
    if (path === undefined) return workspaceSymbols(client, query);

    const languageId = languageForPath(path)?.languageId ?? target.languageId;
    try {
        await client.openDocument(path, languageId);
    } catch {
        return workspaceSymbols(client, query);
    }

    try {
        await waitForProject(client, path, Date.now() + PROJECT_READY_TIMEOUT_MS);
        // Deliberately unguarded: if the project never came up, the real query
        // raises the server's own error instead of reporting an empty workspace.
        return await workspaceSymbols(client, query);
    } finally {
        client.closeDocument(path);
    }
};

interface SymbolSearchArgs {
    readonly query: string;
}

const describe = (symbol: LspSymbol, cwd: string): string =>
    `${symbol.kind} ${symbol.name}${symbol.container ? ` (in ${symbol.container})` : ""} — ` +
    toDisplay(symbol.location, cwd);

const execute = async (rawArgs: unknown, ctx: ToolContext): Promise<ToolResult<string>> => {
    const v = validateArgs<SymbolSearchArgs>(rawArgs, SymbolSearchTool.schema);
    if (!v.ok) return v;
    const query = v.value.query.trim();
    if (query.length === 0) return { ok: false, error: "arg query must not be empty" };

    if (!isLspEnabled(ctx.config, ctx.cwd)) {
        return { ok: false, error: unavailableMessage({ ok: false, reason: "disabled" }) };
    }

    const results = await Promise.all(
        configuredTargets(ctx.config, ctx.cwd).map(async (target) => {
            try {
                const client = await getClient(target, ctx.cwd);
                return {
                    symbols: await warmupSymbols(client, query, ctx.cwd, target),
                    failure: undefined,
                };
            } catch (error) {
                return { symbols: [], failure: startFailureMessage(target, error) };
            }
        }),
    );

    const failures = results.map((r) => r.failure).filter((f): f is string => f !== undefined);
    const symbols = results.flatMap((r) => r.symbols);
    if (symbols.length === 0 && failures.length === results.length) {
        return { ok: false, error: failures.join(" ") };
    }

    const lines = [...new Set(symbols.map((symbol) => describe(symbol, ctx.cwd)))].sort(byLocation);
    const kept = lines.slice(0, MAX_ENTRIES);
    const omitted = lines.length - kept.length;

    const parts: string[] = [];
    if (kept.length > 0) parts.push(kept.join("\n"));
    else parts.push(`(no workspace symbol matches "${query}")`);
    if (omitted > 0) parts.push(`…(${omitted} more not shown)`);
    for (const failure of failures) parts.push(`(${failure})`);

    return {
        ok: true,
        value:
            `<symbol_search query="${attr(query)}" count="${lines.length}">\n` +
            `${truncate(parts.join("\n"))}\n</symbol_search>`,
    };
};

export const SymbolSearchTool: Tool = {
    name: "SymbolSearch",
    description:
        "Searches the workspace for symbols by name using the project's language server — declarations only (classes, functions, methods, constants), not every text match. " +
        "`query` is matched by the server, usually as a fuzzy substring. " +
        "Returns `Kind Name — file:line:column` per hit, sorted, capped at 500 entries. " +
        "Use it to locate a definition when you know a name but not a file; use Grep when you need arbitrary text rather than declared symbols.",
    annotations: { readOnlyHint: true },
    schema: {
        type: "object",
        required: ["query"],
        properties: {
            query: { type: "string" },
        },
    },
    execute,
};
