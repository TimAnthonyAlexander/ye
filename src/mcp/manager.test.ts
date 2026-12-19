import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { ToolContext } from "../tools/types.ts";
import type { McpConfigResult } from "./config.ts";
import {
    getMcpTool,
    mcpInstructions,
    mcpStatus,
    mcpTools,
    refreshMcp,
    resetMcpForTests,
    startMcp,
    waitForMcp,
} from "./manager.ts";

const FAKE = join(import.meta.dir, "fixtures", "fakeServer.ts");

const fake = (name = "fake"): McpConfigResult => ({
    servers: [
        {
            name,
            source: "ye",
            transport: { type: "stdio", command: process.execPath, args: [FAKE], env: {} },
        },
    ],
    skipped: [{ name: "repo", source: "claude-project", reason: "not approved" }],
});

const ctx = (progress: string[] = []): ToolContext =>
    ({
        signal: new AbortController().signal,
        projectId: "test",
        sessionId: "test",
        emitProgress: (lines: readonly string[]) => progress.push(...lines),
    }) as unknown as ToolContext;

afterEach(async () => {
    await resetMcpForTests();
});

test("connects, pages through tools/list, and names tools as Claude Code does", async () => {
    startMcp(import.meta.dir, () => fake("my server"));
    await waitForMcp();
    const status = mcpStatus();
    expect(status.servers[0]?.state).toBe("connected");
    expect(status.servers[0]?.serverVersion).toBe("1.2.3");
    expect(status.skipped).toHaveLength(1);
    // Sorted by name, whatever order the server listed them in: the tool list is
    // part of the prompt-cache prefix, and Peekaboo lists its own differently
    // on each connection.
    expect(mcpTools().map((t) => t.name)).toEqual([
        "mcp__my_server__change",
        "mcp__my_server__crash",
        "mcp__my_server__echo",
        "mcp__my_server__fail",
        "mcp__my_server__hang",
        "mcp__my_server__progress",
    ]);
    const echo = getMcpTool("mcp__my_server__echo")!;
    expect(echo.annotations.readOnlyHint).toBe(true);
    expect(echo.strict).toBe(false);
    expect(echo.schema).not.toHaveProperty("$schema");
    expect(mcpInstructions()).toContain("## my server\nUse echo for echoing.");
});

test("calls tools and maps errors, structured content and progress", async () => {
    startMcp(import.meta.dir, () => fake());
    await waitForMcp();
    expect(await getMcpTool("mcp__fake__echo")!.execute({ text: "hi" }, ctx())).toEqual({
        ok: true,
        value: "echo: hi",
    });
    expect(await getMcpTool("mcp__fake__fail")!.execute({}, ctx())).toEqual({
        ok: false,
        error: "it broke",
    });
    const progress: string[] = [];
    expect(await getMcpTool("mcp__fake__progress")!.execute({}, ctx(progress))).toEqual({
        ok: true,
        value: '{"done":true}',
    });
    expect(progress).toEqual(["halfway (1/2)"]);
});

test("refreshes the tool list on list_changed", async () => {
    startMcp(import.meta.dir, () => fake());
    await waitForMcp();
    await getMcpTool("mcp__fake__change")!.execute({}, ctx());
    for (let i = 0; i < 50 && !getMcpTool("mcp__fake__added"); i += 1) await Bun.sleep(20);
    expect(getMcpTool("mcp__fake__added")).toBeDefined();
});

test("a crash mid-call is reported, not retried, and the next call restarts the server", async () => {
    startMcp(import.meta.dir, () => fake());
    await waitForMcp();
    const crashed = await getMcpTool("mcp__fake__crash")!.execute({}, ctx());
    expect(crashed.ok).toBe(false);
    if (!crashed.ok) expect(crashed.error).toContain("may or may not have run");
    expect(mcpStatus().servers[0]?.state).toBe("disconnected");
    expect(getMcpTool("mcp__fake__echo")).toBeDefined();
    expect(await getMcpTool("mcp__fake__echo")!.execute({ text: "back" }, ctx())).toEqual({
        ok: true,
        value: "echo: back",
    });
    expect(mcpStatus().servers[0]?.state).toBe("connected");
});

test("an aborted call returns without waiting for the server", async () => {
    startMcp(import.meta.dir, () => fake());
    await waitForMcp();
    const controller = new AbortController();
    const pending = getMcpTool("mcp__fake__hang")!.execute({}, {
        ...ctx(),
        signal: controller.signal,
    } as ToolContext);
    controller.abort();
    expect(await pending).toEqual({ ok: false, error: "aborted" });
});

test("refreshMcp starts added servers and stops removed ones without touching the rest", async () => {
    let config: McpConfigResult = fake("first");
    let version = 1;
    startMcp(
        import.meta.dir,
        () => config,
        () => String(version),
    );
    await waitForMcp();
    const firstEcho = getMcpTool("mcp__first__echo");
    expect(firstEcho).toBeDefined();

    expect(refreshMcp()).toEqual([]);

    config = { servers: [...fake("first").servers, ...fake("second").servers], skipped: [] };
    version = 2;
    expect(refreshMcp()).toEqual(["second"]);
    await waitForMcp();
    expect(getMcpTool("mcp__second__echo")).toBeDefined();
    expect(getMcpTool("mcp__first__echo")).toBe(firstEcho!);

    config = fake("second");
    version = 3;
    expect(refreshMcp()).toEqual([]);
    expect(getMcpTool("mcp__first__echo")).toBeUndefined();
    expect(mcpStatus().servers.map((s) => s.name)).toEqual(["second"]);
    expect(await getMcpTool("mcp__second__echo")!.execute({ text: "still" }, ctx())).toEqual({
        ok: true,
        value: "echo: still",
    });
});

test("a server whose command changed is restarted", async () => {
    let config: McpConfigResult = fake("svc");
    let version = 1;
    startMcp(
        import.meta.dir,
        () => config,
        () => String(version),
    );
    await waitForMcp();
    config = {
        servers: [
            {
                name: "svc",
                source: "ye",
                transport: { type: "stdio", command: "/nonexistent/mcp-server", args: [], env: {} },
            },
        ],
        skipped: [],
    };
    version = 2;
    expect(refreshMcp()).toEqual(["svc"]);
    await waitForMcp();
    expect(mcpStatus().servers[0]?.state).toBe("failed");
    expect(mcpTools()).toHaveLength(0);
});

test("a server that cannot start is failed with the reason", async () => {
    startMcp(import.meta.dir, () => ({
        servers: [
            {
                name: "broken",
                source: "claude-user",
                transport: { type: "stdio", command: "/nonexistent/mcp-server", args: [], env: {} },
            },
        ],
        skipped: [],
    }));
    await waitForMcp();
    const s = mcpStatus().servers[0]!;
    expect(s.state).toBe("failed");
    expect(s.error).toContain("/nonexistent/mcp-server");
    expect(mcpTools()).toHaveLength(0);
});
