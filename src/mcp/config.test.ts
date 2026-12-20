import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expandEnv, loadMcpConfig, type McpConfigPaths } from "./config.ts";

let dir: string;
let paths: McpConfigPaths;
const ROOT = "/work/repo";

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ye-mcp-config-"));
    paths = {
        yeConfig: join(dir, "ye.json"),
        claudeJson: join(dir, "claude.json"),
        claudeSettings: [join(dir, "settings.json")],
        projectMcpJson: join(dir, "mcp.json"),
    };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (path: string, value: unknown): void => writeFileSync(path, JSON.stringify(value));

test("expandEnv handles defaults and records missing variables", () => {
    const missing = new Set<string>();
    expect(expandEnv("${A}-${B:-dflt}-${C}", { A: "a" }, missing)).toBe("a-dflt-");
    expect([...missing]).toEqual(["C"]);
});

test("Claude user scope, local scope and Ye config merge by precedence", () => {
    write(paths.claudeJson, {
        mcpServers: {
            tola: {
                type: "http",
                url: "https://tola.team/api/mcp",
                headers: { Authorization: "Bearer ${TOKEN}" },
            },
            img: { command: "npx", args: ["-y", "img"], env: { KEY: "${KEY:-none}" } },
        },
        projects: { [ROOT]: { mcpServers: { img: { command: "local-img" } } } },
    });
    write(paths.yeConfig, { mcpServers: { tola: { type: "sse", url: "https://ye.example/sse" } } });
    const { servers, skipped } = loadMcpConfig(ROOT, paths, { TOKEN: "t" }, ROOT);
    expect(skipped).toEqual([]);
    expect(servers).toEqual([
        {
            name: "tola",
            source: "ye",
            transport: { type: "sse", url: "https://ye.example/sse", headers: {} },
        },
        {
            name: "img",
            source: "claude-local",
            transport: { type: "stdio", command: "local-img", args: [], env: {} },
        },
    ]);
});

test("a missing env var or unknown transport skips just that server", () => {
    write(paths.claudeJson, {
        mcpServers: {
            a: { type: "http", url: "https://x", headers: { Authorization: "Bearer ${NOPE}" } },
            b: { type: "ws", url: "wss://x" },
            c: { command: "ok" },
        },
    });
    const { servers, skipped } = loadMcpConfig(ROOT, paths, {}, ROOT);
    expect(servers.map((s) => s.name)).toEqual(["c"]);
    expect(skipped.map((s) => [s.name, s.reason])).toEqual([
        ["a", "environment variable NOPE not set"],
        ["b", 'transport "ws" is not supported'],
    ]);
});

test(".mcp.json loads only what Claude Code approved", () => {
    write(paths.projectMcpJson, {
        mcpServers: { yes: { command: "y" }, no: { command: "n" }, off: { command: "o" } },
    });
    write(paths.claudeJson, {
        projects: {
            [ROOT]: { enabledMcpjsonServers: ["yes", "off"], disabledMcpjsonServers: ["off"] },
        },
    });
    const first = loadMcpConfig(ROOT, paths, {}, ROOT);
    expect(first.servers.map((s) => s.name)).toEqual(["yes"]);
    expect(first.skipped.map((s) => s.name).sort()).toEqual(["no", "off"]);

    write(paths.claudeSettings[0]!, { enableAllProjectMcpServers: true });
    expect(
        loadMcpConfig(ROOT, paths, {}, ROOT)
            .servers.map((s) => s.name)
            .sort(),
    ).toEqual(["no", "yes"]);
});

test("disabled in Ye config or in Claude Code's project toggle", () => {
    write(paths.claudeJson, {
        mcpServers: { a: { command: "a" }, b: { command: "b" }, c: { command: "c" } },
        projects: { [ROOT]: { disabledMcpServers: ["b"] } },
    });
    write(paths.yeConfig, { mcpServers: { a: { disabled: true } } });
    const { servers, skipped } = loadMcpConfig(ROOT, paths, {}, ROOT);
    expect(servers.map((s) => s.name)).toEqual(["c"]);
    expect(skipped.map((s) => s.reason)).toEqual([
        "disabled in ~/.ye/config.json",
        "disabled in Claude Code for this project",
    ]);
});

test("the Claude project entry is found by cwd before the repo root", () => {
    write(paths.claudeJson, {
        projects: {
            [ROOT]: { mcpServers: { r: { command: "root" } } },
            [`${ROOT}/sub`]: { mcpServers: { s: { command: "sub" } } },
        },
    });
    expect(loadMcpConfig(ROOT, paths, {}, `${ROOT}/sub`).servers.map((s) => s.name)).toEqual(["s"]);
    expect(loadMcpConfig(ROOT, paths, {}, "/elsewhere").servers.map((s) => s.name)).toEqual(["r"]);
});

test("YE_NO_CLAUDE_MCP=1 starts only the servers in Ye's own config", () => {
    write(paths.claudeJson, {
        mcpServers: { playwright: { command: "npx" } },
        projects: {
            [ROOT]: {
                mcpServers: { local: { command: "local" } },
                enableAllProjectMcpServers: true,
            },
        },
    });
    write(paths.projectMcpJson, { mcpServers: { repo: { command: "repo" } } });
    write(paths.yeConfig, { mcpServers: { own: { command: "own" } } });
    const names = (env: Record<string, string>) =>
        loadMcpConfig(ROOT, paths, env, ROOT)
            .servers.map((s) => s.name)
            .sort();
    expect(names({})).toEqual(["local", "own", "playwright", "repo"]);
    expect(names({ YE_NO_CLAUDE_MCP: "1" })).toEqual(["own"]);
});
