import { afterEach, expect, test } from "bun:test";
import { McpClient } from "./client.ts";
import { HttpTransport, SseTransport } from "./transport.ts";

const servers: Array<{ stop(force?: boolean): unknown }> = [];
afterEach(() => {
    for (const s of servers.splice(0)) s.stop(true);
});

const initResult = (id: unknown) => ({
    jsonrpc: "2.0",
    id,
    result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "h" } },
});

test("Streamable HTTP: session id, JSON and SSE answers, protocol header", async () => {
    const seen: Array<{
        method: string;
        session: string | null;
        version: string | null;
        auth: string | null;
    }> = [];
    const server = Bun.serve({
        port: 0,
        async fetch(req) {
            if (req.method === "DELETE") return new Response(null, { status: 200 });
            const m = (await req.json()) as { id?: number; method: string };
            seen.push({
                method: m.method,
                session: req.headers.get("mcp-session-id"),
                version: req.headers.get("mcp-protocol-version"),
                auth: req.headers.get("authorization"),
            });
            if (m.method === "initialize") {
                return Response.json(initResult(m.id), { headers: { "mcp-session-id": "s-1" } });
            }
            if (m.id === undefined) return new Response(null, { status: 202 });
            if (m.method === "tools/list") {
                const body =
                    `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: {} })}\n\n` +
                    `data: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "t" }] } })}\n\n`;
                return new Response(body, { headers: { "content-type": "text/event-stream" } });
            }
            return Response.json({ jsonrpc: "2.0", id: m.id, result: { content: [] } });
        },
    });
    servers.push(server);
    const client = new McpClient(
        new HttpTransport({
            type: "http",
            url: `http://localhost:${server.port}/mcp`,
            headers: { Authorization: "Bearer x" },
        }),
    );
    await client.connect(5000);
    expect((await client.listTools(5000)).map((t) => t.name)).toEqual(["t"]);
    expect(await client.callTool("t", {}, {})).toEqual({ content: [] });
    await client.close();
    expect(seen.map((s) => s.method)).toEqual([
        "initialize",
        "notifications/initialized",
        "tools/list",
        "tools/call",
    ]);
    expect(seen[0]).toEqual({
        method: "initialize",
        session: null,
        version: null,
        auth: "Bearer x",
    });
    expect(seen[2]).toMatchObject({ session: "s-1", version: "2025-06-18" });
});

test("Streamable HTTP: 401 explains that OAuth is not supported", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response("no", { status: 401 }) });
    servers.push(server);
    const client = new McpClient(
        new HttpTransport({ type: "http", url: `http://localhost:${server.port}/`, headers: {} }),
    );
    await expect(client.connect(5000)).rejects.toThrow(/OAuth sign-in is not supported/);
});

test("legacy SSE: endpoint event, then answers on the stream", async () => {
    let push: ((text: string) => void) | undefined;
    const server = Bun.serve({
        port: 0,
        async fetch(req) {
            const url = new URL(req.url);
            if (req.method === "GET") {
                const stream = new ReadableStream<Uint8Array>({
                    start(controller) {
                        const enc = new TextEncoder();
                        push = (text) => controller.enqueue(enc.encode(text));
                        push("event: endpoint\ndata: /messages?session=abc\n\n");
                    },
                });
                return new Response(stream, { headers: { "content-type": "text/event-stream" } });
            }
            expect(url.pathname).toBe("/messages");
            expect(url.searchParams.get("session")).toBe("abc");
            const m = (await req.json()) as { id?: number; method: string };
            if (m.id !== undefined) {
                const reply =
                    m.method === "initialize"
                        ? initResult(m.id)
                        : { jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "legacy" }] } };
                push?.(`event: message\ndata: ${JSON.stringify(reply)}\n\n`);
            }
            return new Response(null, { status: 202 });
        },
    });
    servers.push(server);
    const client = new McpClient(
        new SseTransport({ type: "sse", url: `http://localhost:${server.port}/sse`, headers: {} }),
    );
    await client.connect(5000);
    expect((await client.listTools(5000)).map((t) => t.name)).toEqual(["legacy"]);
    await client.close();
});
