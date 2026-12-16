// A stdio MCP server for tests: newline-delimited JSON-RPC, written by hand so
// the client is tested against the wire format and not against itself.
const out = (m: unknown): void => {
    process.stdout.write(`${JSON.stringify(m)}\n`);
};

let extraTool = false;

const tools = (): unknown[] => [
    {
        name: "echo",
        description: "Echo the text back",
        inputSchema: {
            $schema: "http://json-schema.org/draft-07/schema#",
            type: "object",
            properties: { text: { type: "string" } },
        },
        annotations: { readOnlyHint: true },
    },
    { name: "fail", inputSchema: { type: "object" } },
    { name: "progress", inputSchema: { type: "object" } },
    { name: "crash", inputSchema: { type: "object" } },
    { name: "change", inputSchema: { type: "object" } },
    { name: "hang", inputSchema: { type: "object" } },
    ...(extraTool ? [{ name: "added", inputSchema: { type: "object" } }] : []),
];

const handle = (m: { id?: number; method?: string; params?: any }): void => {
    if (m.method === undefined) return;
    switch (m.method) {
        case "initialize":
            out({
                jsonrpc: "2.0",
                id: m.id,
                result: {
                    protocolVersion: m.params.protocolVersion,
                    capabilities: { tools: { listChanged: true } },
                    serverInfo: { name: "fake", version: "1.2.3" },
                    instructions: "Use echo for echoing.",
                },
            });
            out({ jsonrpc: "2.0", id: "srv-1", method: "ping" });
            return;
        case "tools/list": {
            const all = tools();
            const page = m.params?.cursor === "2" ? all.slice(3) : all.slice(0, 3);
            out({
                jsonrpc: "2.0",
                id: m.id,
                result: { tools: page, ...(m.params?.cursor ? {} : { nextCursor: "2" }) },
            });
            return;
        }
        case "tools/call": {
            const name = m.params.name;
            if (name === "echo") {
                out({
                    jsonrpc: "2.0",
                    id: m.id,
                    result: {
                        content: [{ type: "text", text: `echo: ${m.params.arguments.text}` }],
                    },
                });
            } else if (name === "fail") {
                out({
                    jsonrpc: "2.0",
                    id: m.id,
                    result: { isError: true, content: [{ type: "text", text: "it broke" }] },
                });
            } else if (name === "progress") {
                const token = m.params._meta?.progressToken;
                out({
                    jsonrpc: "2.0",
                    method: "notifications/progress",
                    params: { progressToken: token, progress: 1, total: 2, message: "halfway" },
                });
                out({
                    jsonrpc: "2.0",
                    id: m.id,
                    result: { content: [], structuredContent: { done: true } },
                });
            } else if (name === "crash") {
                process.exit(3);
            } else if (name === "change") {
                extraTool = true;
                out({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
                out({
                    jsonrpc: "2.0",
                    id: m.id,
                    result: { content: [{ type: "text", text: "ok" }] },
                });
            }
            return;
        }
        default:
            if (m.id !== undefined) {
                out({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "nope" } });
            }
    }
};

process.stderr.write("fake server starting\n");
process.stdout.write("not json, a stray log line\n");
let buffer = "";
for await (const chunk of process.stdin) {
    buffer += new TextDecoder().decode(chunk);
    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (line.trim()) handle(JSON.parse(line));
    }
}
