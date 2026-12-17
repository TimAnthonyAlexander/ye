import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Config } from "../../config/index.ts";
import { DEFAULT_CONFIG } from "../../config/defaults.ts";
import { FALLBACK_CONTEXT_WINDOW } from "../../config/index.ts";
import type { OpenAIRequestBody } from "../openai/adapt.ts";
import type { ProviderEvent, ProviderInput } from "../types.ts";
import { buildLlamaFromConfig, firstLlamaModel, toLlamaBody } from "./index.ts";

const MODEL_PATH = "/opt/llm/models/Qwen_Qwen3.6-35B-A3B-Q4_K_M.gguf";

// The event sequence a real llama-server (b-series, December 2026) streams for
// a tool call: thinking as reasoning_text, then the call, closed only by
// output_item.done — there is no function_call_arguments.done.
const TOOL_CALL_SSE = [
    { type: "response.created", response: { status: "in_progress" } },
    {
        type: "response.output_item.added",
        output_index: 0,
        item: { id: "rs_1", type: "reasoning" },
    },
    { type: "response.reasoning_text.delta", delta: "Read the file.", item_id: "rs_1" },
    {
        type: "response.output_item.done",
        output_index: 0,
        item: { id: "rs_1", type: "reasoning", summary: [], encrypted_content: "" },
    },
    {
        type: "response.output_item.added",
        output_index: 1,
        item: { id: "fc_A", type: "function_call", call_id: "call_A", name: "Read", arguments: "" },
    },
    { type: "response.function_call_arguments.delta", delta: '{"path":', item_id: "fc_A" },
    { type: "response.function_call_arguments.delta", delta: '"src/a.ts"}', item_id: "fc_A" },
    {
        type: "response.output_item.done",
        output_index: 1,
        item: {
            id: "fc_A",
            type: "function_call",
            status: "completed",
            arguments: '{"path":"src/a.ts"}',
            call_id: "call_A",
            name: "Read",
        },
    },
    {
        type: "response.completed",
        response: {
            status: "completed",
            usage: {
                input_tokens: 275,
                output_tokens: 66,
                input_tokens_details: { cached_tokens: 200 },
            },
        },
    },
]
    .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    .join("");

interface Captured {
    path: string;
    auth: string | null;
    body: Record<string, unknown>;
}

const KEY = "secret-key";
let server: ReturnType<typeof Bun.serve>;
let captured: Captured;
let modelsCalls = 0;
let lastAuth: string | null = null;

beforeAll(() => {
    server = Bun.serve({
        port: 0,
        fetch: async (req) => {
            const path = new URL(req.url).pathname;
            const auth = req.headers.get("authorization");
            lastAuth = auth;
            if (auth !== `Bearer ${KEY}`) {
                return new Response(
                    JSON.stringify({ error: { message: "Invalid API Key", code: 401 } }),
                    { status: 401 },
                );
            }
            if (path === "/v1/models") {
                modelsCalls++;
                return Response.json({
                    object: "list",
                    data: [
                        {
                            id: MODEL_PATH,
                            aliases: [MODEL_PATH],
                            object: "model",
                            meta: { n_ctx: 16384, n_ctx_train: 262144 },
                        },
                    ],
                });
            }
            captured = { path, auth, body: (await req.json()) as Record<string, unknown> };
            return new Response(TOOL_CALL_SSE, {
                headers: { "Content-Type": "text/event-stream" },
            });
        },
    });
});

afterAll(() => {
    server.stop(true);
});

const config = (baseUrl: string, apiKey?: string): Config => ({
    ...DEFAULT_CONFIG,
    providers: {
        ...DEFAULT_CONFIG.providers,
        llama: {
            baseUrl,
            apiKeyEnv: "YE_TEST_LLAMA_KEY_UNSET",
            ...(apiKey !== undefined ? { apiKey } : {}),
        },
    },
});

const input = (over: Partial<ProviderInput> = {}): ProviderInput => ({
    model: MODEL_PATH,
    messages: [
        { role: "system", content: "You are Ye." },
        { role: "user", content: "Read src/a.ts" },
    ],
    tools: [
        {
            name: "Read",
            description: "Read a file",
            parameters: {
                type: "object",
                properties: { path: { type: "string" }, limit: { type: "integer" } },
                required: ["path"],
            },
        },
    ],
    maxTokens: 2000,
    cacheKey: "proj",
    providerOptions: { effort: "high" },
    ...over,
});

const collect = async (it: AsyncIterable<ProviderEvent>): Promise<ProviderEvent[]> => {
    const out: ProviderEvent[] = [];
    for await (const e of it) out.push(e);
    return out;
};

describe("llama provider against a llama-server stand-in", () => {
    test("posts to <root>/v1/responses with the key, from a URL given with /v1/", async () => {
        const p = buildLlamaFromConfig(config(`${server.url.origin}/v1/`, KEY));
        await collect(p.stream(input()));
        expect(captured.path).toBe("/v1/responses");
        expect(captured.auth).toBe(`Bearer ${KEY}`);
    });

    test("sends only fields llama-server reads, system text as instructions", async () => {
        const p = buildLlamaFromConfig(config(server.url.origin, KEY));
        await collect(p.stream(input()));
        expect(Object.keys(captured.body).sort()).toEqual(
            [
                "input",
                "instructions",
                "max_output_tokens",
                "model",
                "parallel_tool_calls",
                "stream",
                "tools",
            ].sort(),
        );
        expect(captured.body["instructions"]).toBe("You are Ye.");
    });

    test("tool schemas go as written, so optional arguments stay optional", async () => {
        const p = buildLlamaFromConfig(config(server.url.origin, KEY));
        await collect(p.stream(input()));
        const tool = (captured.body["tools"] as Record<string, unknown>[])[0]!;
        expect(tool["strict"]).toBe(false);
        expect((tool["parameters"] as { required: string[] }).required).toEqual(["path"]);
    });

    test("a call closed only by output_item.done becomes one tool_call; thinking streams", async () => {
        const p = buildLlamaFromConfig(config(server.url.origin, KEY));
        const events = await collect(p.stream(input()));
        const calls = events.filter((e) => e.type === "tool_call");
        expect(calls).toEqual([
            { type: "tool_call", id: "call_A", name: "Read", args: { path: "src/a.ts" } },
        ]);
        expect(events).toContainEqual({ type: "reasoning.delta", text: "Read the file." });
        expect(events).toContainEqual({
            type: "usage",
            usage: { inputTokens: 75, outputTokens: 66, cacheReadTokens: 200 },
        });
        // An empty encrypted_content cannot be replayed, so nothing is kept.
        expect(events.some((e) => e.type === "reasoning.complete")).toBe(false);
    });

    test("internal calls switch the model's thinking off", async () => {
        const p = buildLlamaFromConfig(config(server.url.origin, KEY));
        await collect(p.stream(input({ providerOptions: { reasoning: false } })));
        expect(captured.body["chat_template_kwargs"]).toEqual({ enable_thinking: false });
        await collect(p.stream(input()));
        expect(captured.body["chat_template_kwargs"]).toBeUndefined();
    });

    test("context size is the server's n_ctx, asked once", async () => {
        const before = modelsCalls;
        const p = buildLlamaFromConfig(config(server.url.origin, KEY));
        expect(await p.getContextSize(MODEL_PATH)).toBe(16384);
        expect(await p.getContextSize("llama-server")).toBe(16384);
        expect(modelsCalls - before).toBe(1);
    });

    test("a refused key leaves the fallback window and refuses the turn as auth", async () => {
        const p = buildLlamaFromConfig(config(server.url.origin, "wrong"));
        expect(await p.getContextSize(MODEL_PATH)).toBe(FALLBACK_CONTEXT_WINDOW);
        const events = await collect(p.stream(input()));
        const stop = events.at(-1);
        expect(stop?.type === "stop" && stop.error?.kind).toBe("auth");
    });

    test("without a key no Authorization header is sent", async () => {
        const p = buildLlamaFromConfig(config(server.url.origin));
        await collect(p.stream(input()));
        expect(lastAuth).toBeNull();
        expect(await firstLlamaModel(config(server.url.origin))).toBeUndefined();
        expect(lastAuth).toBeNull();
    });

    test("a switch starts on the model the server serves", async () => {
        expect(await firstLlamaModel(config(server.url.origin, KEY))).toBe(MODEL_PATH);
    });

    test("the first event may take the slow-start allowance", () => {
        const p = buildLlamaFromConfig(config(server.url.origin, KEY));
        expect(p.slowStartMs).toBeGreaterThanOrEqual(300_000);
    });
});

describe("toLlamaBody", () => {
    test("drops the OpenAI-only fields", () => {
        const body = {
            model: "m",
            input: [],
            stream: true,
            store: false,
            include: ["reasoning.encrypted_content"],
            prompt_cache_key: "k",
            prompt_cache_retention: "24h",
            reasoning: { effort: "high" },
        } as unknown as OpenAIRequestBody;
        expect(toLlamaBody(body, { model: "m", messages: [] })).toEqual({
            model: "m",
            input: [],
            stream: true,
        } as unknown as OpenAIRequestBody);
    });
});
