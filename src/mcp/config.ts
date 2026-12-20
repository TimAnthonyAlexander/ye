import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG_FILE } from "../config/paths.ts";

export type McpSource = "ye" | "claude-user" | "claude-project" | "claude-local";

export type McpTransportSpec =
    | {
          readonly type: "stdio";
          readonly command: string;
          readonly args: readonly string[];
          readonly env: Readonly<Record<string, string>>;
      }
    | {
          readonly type: "http" | "sse";
          readonly url: string;
          readonly headers: Readonly<Record<string, string>>;
      };

export interface McpServerSpec {
    readonly name: string;
    readonly source: McpSource;
    readonly transport: McpTransportSpec;
}

// A server that is configured but will not be started, with the reason. Shown
// by /mcp so a server that silently never appears can be explained.
export interface McpSkippedServer {
    readonly name: string;
    readonly source: McpSource;
    readonly reason: string;
}

export interface McpConfigResult {
    readonly servers: readonly McpServerSpec[];
    readonly skipped: readonly McpSkippedServer[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);

const stringArray = (v: unknown): readonly string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

const readJson = (path: string): unknown => {
    try {
        return JSON.parse(readFileSync(path, "utf8"));
    } catch {
        return undefined;
    }
};

// Claude Code's expansion: `${VAR}` and `${VAR:-default}` in command, args, env,
// url and headers. A variable that is unset and has no default leaves the
// server unstartable rather than sending an empty token.
const VAR = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

export const expandEnv = (
    text: string,
    env: Readonly<Record<string, string | undefined>>,
    missing: Set<string>,
): string =>
    text.replace(VAR, (_, name: string, fallback: string | undefined) => {
        const value = env[name];
        if (value !== undefined && value !== "") return value;
        if (fallback !== undefined) return fallback;
        missing.add(name);
        return "";
    });

const expandRecord = (
    v: unknown,
    env: Readonly<Record<string, string | undefined>>,
    missing: Set<string>,
): Record<string, string> => {
    const out: Record<string, string> = {};
    if (!isRecord(v)) return out;
    for (const [k, value] of Object.entries(v)) {
        if (typeof value === "string") out[k] = expandEnv(value, env, missing);
    }
    return out;
};

export type ParsedEntry =
    | { readonly ok: true; readonly transport: McpTransportSpec }
    | { readonly ok: false; readonly reason: string };

export const parseServerEntry = (
    raw: unknown,
    env: Readonly<Record<string, string | undefined>>,
): ParsedEntry => {
    if (!isRecord(raw)) return { ok: false, reason: "entry is not an object" };
    const missing = new Set<string>();
    const type = raw["type"] ?? (typeof raw["command"] === "string" ? "stdio" : raw["type"]);
    let transport: McpTransportSpec;
    if (type === "stdio") {
        if (typeof raw["command"] !== "string" || raw["command"].length === 0) {
            return { ok: false, reason: "stdio server has no command" };
        }
        transport = {
            type: "stdio",
            command: expandEnv(raw["command"], env, missing),
            args: stringArray(raw["args"]).map((a) => expandEnv(a, env, missing)),
            env: expandRecord(raw["env"], env, missing),
        };
    } else if (type === "http" || type === "sse") {
        if (typeof raw["url"] !== "string" || raw["url"].length === 0) {
            return { ok: false, reason: `${type} server has no url` };
        }
        transport = {
            type,
            url: expandEnv(raw["url"], env, missing),
            headers: expandRecord(raw["headers"], env, missing),
        };
    } else {
        return { ok: false, reason: `transport "${String(type)}" is not supported` };
    }
    if (missing.size > 0) {
        return {
            ok: false,
            reason: `environment variable${missing.size === 1 ? "" : "s"} ${[...missing].join(", ")} not set`,
        };
    }
    return { ok: true, transport };
};

export interface McpConfigPaths {
    readonly yeConfig: string;
    readonly claudeJson: string;
    readonly claudeSettings: readonly string[];
    readonly projectMcpJson: string;
}

export const defaultMcpPaths = (projectRoot: string): McpConfigPaths => ({
    yeConfig: CONFIG_FILE,
    claudeJson: join(homedir(), ".claude.json"),
    claudeSettings: [
        join(homedir(), ".claude", "settings.json"),
        join(projectRoot, ".claude", "settings.json"),
        join(projectRoot, ".claude", "settings.local.json"),
    ],
    projectMcpJson: join(projectRoot, ".mcp.json"),
});

// A repo's `.mcp.json` names commands to run, so it is not trusted just for
// being checked out. Ye honors the approval the user already gave in Claude
// Code: a name in `enabledMcpjsonServers`, or `enableAllProjectMcpServers`,
// from ~/.claude.json's project entry or any Claude settings file.
const projectApproval = (
    claudeProject: Record<string, unknown> | undefined,
    settings: readonly unknown[],
): { readonly all: boolean; readonly enabled: Set<string>; readonly disabled: Set<string> } => {
    const enabled = new Set<string>();
    const disabled = new Set<string>();
    let all = false;
    for (const s of [claudeProject, ...settings]) {
        if (!isRecord(s)) continue;
        if (s["enableAllProjectMcpServers"] === true) all = true;
        for (const n of stringArray(s["enabledMcpjsonServers"])) enabled.add(n);
        for (const n of stringArray(s["disabledMcpjsonServers"])) disabled.add(n);
    }
    return { all, enabled, disabled };
};

// Precedence, low to high: Claude user scope, Ye's own config, the project's
// approved `.mcp.json`, Claude local scope (~/.claude.json's entry for this
// project). A later source replaces an earlier server of the same name. In Ye's
// config, `{"name": {"disabled": true}}` turns a server off whichever file
// defines it; Claude Code's own per-project toggle (`disabledMcpServers`) is
// honored too.
export const loadMcpConfig = (
    projectRoot: string,
    paths: McpConfigPaths = defaultMcpPaths(projectRoot),
    env: Readonly<Record<string, string | undefined>> = process.env,
    cwd: string = process.cwd(),
): McpConfigResult => {
    const ye = readJson(paths.yeConfig);
    const claude = readJson(paths.claudeJson);
    const claudeProjects = isRecord(claude) ? claude["projects"] : undefined;
    // Claude Code keys a project by the directory it was started in, which is
    // usually but not always the repo root.
    const projectEntry = (key: string): Record<string, unknown> | undefined => {
        const v = isRecord(claudeProjects) ? claudeProjects[key] : undefined;
        return isRecord(v) ? v : undefined;
    };
    const claudeProject = projectEntry(cwd) ?? projectEntry(projectRoot);
    const settings = paths.claudeSettings.map(readJson);
    const mcpJson = readJson(paths.projectMcpJson);

    const allLayers: Array<readonly [McpSource, unknown]> = [
        ["claude-user", isRecord(claude) ? claude["mcpServers"] : undefined],
        ["ye", isRecord(ye) ? ye["mcpServers"] : undefined],
        ["claude-project", isRecord(mcpJson) ? mcpJson["mcpServers"] : undefined],
        ["claude-local", claudeProject?.["mcpServers"]],
    ];
    // A Ye run unattended by an app (Hey Timothy) must not start the user's own servers:
    // Playwright on their real Chrome, Peekaboo on their screen. It gets Ye's config only.
    const layers =
        env["YE_NO_CLAUDE_MCP"] === "1"
            ? allLayers.filter(([source]) => source === "ye")
            : allLayers;

    const approval = projectApproval(claudeProject, settings);
    const claudeDisabled = new Set(stringArray(claudeProject?.["disabledMcpServers"]));
    const yeDisabled = new Set<string>();

    const chosen = new Map<string, { source: McpSource; raw: unknown }>();
    const skipped: McpSkippedServer[] = [];
    for (const [source, servers] of layers) {
        if (!isRecord(servers)) continue;
        for (const [name, raw] of Object.entries(servers)) {
            if (source === "ye" && isRecord(raw) && raw["disabled"] === true) {
                yeDisabled.add(name);
                continue;
            }
            if (source === "claude-project") {
                const approved =
                    !approval.disabled.has(name) && (approval.all || approval.enabled.has(name));
                if (!approved) {
                    skipped.push({
                        name,
                        source,
                        reason: "in .mcp.json but not approved in Claude Code",
                    });
                    continue;
                }
            }
            chosen.set(name, { source, raw });
        }
    }

    const servers: McpServerSpec[] = [];
    for (const [name, { source, raw }] of chosen) {
        if (yeDisabled.has(name)) {
            skipped.push({ name, source, reason: "disabled in ~/.ye/config.json" });
            continue;
        }
        if (claudeDisabled.has(name)) {
            skipped.push({ name, source, reason: "disabled in Claude Code for this project" });
            continue;
        }
        const parsed = parseServerEntry(raw, env);
        if (!parsed.ok) {
            skipped.push({ name, source, reason: parsed.reason });
            continue;
        }
        servers.push({ name, source, transport: parsed.transport });
    }
    return { servers, skipped };
};
