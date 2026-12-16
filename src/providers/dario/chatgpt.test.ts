import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Config } from "../../config/index.ts";
import { DEFAULT_CONFIG } from "../../config/defaults.ts";
import { PROVIDER_IDS } from "../index.ts";
import { lookupPricing } from "../pricing.ts";
import type { ProviderEvent } from "../types.ts";
import { buildDarioOpenAIFromConfig, CODEX_BODY_FIELDS, toCodexBody } from "./chatgpt.ts";

// A local stand-in for dario's POST /v1/responses: the codex passthrough
// streams Responses events and refuses a non-streaming body with a 400.
const SSE = [
    'data: {"type":"response.output_text.delta","delta":"hello"}',
    'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":5,"output_tokens":1}}}',
].join("\n\n");

interface Captured {
    path: string;
    auth: string | null;
    consumer: string | null;
    body: Record<string, unknown>;
}

let server: ReturnType<typeof Bun.serve>;
let captured: Captured;

beforeAll(() => {
    server = Bun.serve({
        port: 0,
        fetch: async (req) => {
            captured = {
                path: new URL(req.url).pathname,
                auth: req.headers.get("authorization"),
                consumer: req.headers.get("x-dario-consumer"),
                body: (await req.json()) as Record<string, unknown>,
            };
            if (captured.body["stream"] !== true) {
                return new Response(
                    JSON.stringify({ error: { message: "stream: true is required" } }),
                    {
                        status: 400,
                    },
                );
            }
            const headers: Record<string, string> = { "content-type": "text/event-stream" };
            if (captured.body["model"] === "gpt-6.2-sol")
                headers["x-dario-pool-fallback"] = "claude-sonnet-5";
            return new Response(SSE, { headers });
        },
    });
});

afterAll(() => server.stop(true));

const configAt = (baseUrl: string): Config => ({
    ...DEFAULT_CONFIG,
    providers: {
        ...DEFAULT_CONFIG.providers,
        "dario-openai": { baseUrl, apiKeyEnv: "YE_TEST_UNSET_DARIO_KEY" },
    },
});

const drain = async (stream: AsyncIterable<ProviderEvent>): Promise<ProviderEvent[]> => {
    const events: ProviderEvent[] = [];
    for await (const e of stream) events.push(e);
    return events;
};

describe("toCodexBody", () => {
    test("keeps exactly the fields the Codex backend accepts", () => {
        const body = toCodexBody({
            model: "gpt-5.6-sol",
            input: [],
            stream: true,
            store: false,
            include: ["reasoning.encrypted_content"],
            max_output_tokens: 1024,
            temperature: 0,
            prompt_cache_key: "p",
            prompt_cache_retention: "24h",
            prompt_cache_options: { mode: "implicit", ttl: "12h" },
            reasoning: { effort: "low" },
        });
        expect(Object.keys(body).sort()).toEqual(
            [
                "include",
                "input",
                "model",
                "prompt_cache_key",
                "reasoning",
                "store",
                "stream",
            ].sort(),
        );
        expect(Object.keys(body).every((k) => CODEX_BODY_FIELDS.includes(k))).toBe(true);
    });
});

describe("dario-openai on the wire", () => {
    test("posts to /v1/responses with an allowlisted, streamed body", async () => {
        const provider = buildDarioOpenAIFromConfig(configAt(server.url.origin));
        const events = await drain(
            provider.stream({
                model: "gpt-5.6-sol",
                messages: [
                    { role: "system", content: "You are Ye." },
                    { role: "user", content: "hi" },
                ],
                tools: [{ name: "Read", description: "read", parameters: { type: "object" } }],
                maxTokens: 2048,
                temperature: 0,
                cacheKey: "project",
            }),
        );
        expect(captured.path).toBe("/v1/responses");
        expect(captured.auth).toBe("Bearer dario");
        expect(captured.consumer).toBe("ye");
        expect(Object.keys(captured.body).every((k) => CODEX_BODY_FIELDS.includes(k))).toBe(true);
        expect(captured.body["max_output_tokens"]).toBeUndefined();
        expect(captured.body["prompt_cache_options"]).toBeUndefined();
        expect(captured.body["store"]).toBe(false);
        expect(captured.body["include"]).toEqual(["reasoning.encrypted_content"]);
        expect(captured.body["prompt_cache_key"]).toBe("project");
        expect(events.map((e) => e.type)).toContain("text.delta");
    });

    test("a batch request is streamed anyway — the backend has no batch mode", async () => {
        const provider = buildDarioOpenAIFromConfig(configAt(server.url.origin));
        const events = await drain(
            provider.stream({
                model: "gpt-5.6-sol",
                messages: [{ role: "user", content: "hi" }],
                stream: false,
            }),
        );
        expect(captured.body["stream"]).toBe(true);
        expect(events.find((e) => e.type === "text.delta")).toEqual({
            type: "text.delta",
            text: "hello",
        });
        expect(events.at(-1)).toMatchObject({ type: "stop", reason: "end_turn" });
    });

    test("system text goes in `instructions` even on gpt-6.2+", async () => {
        const provider = buildDarioOpenAIFromConfig(configAt(server.url.origin));
        await drain(
            provider.stream({
                model: "gpt-6.2-sol",
                messages: [
                    { role: "system", content: "You are Ye." },
                    { role: "user", content: "hi" },
                ],
            }),
        );
        expect(captured.body["instructions"]).toBe("You are Ye.");
        expect(JSON.stringify(captured.body["input"])).not.toContain("developer");
    });

    test("x-dario-pool-fallback names the model that answered", async () => {
        const provider = buildDarioOpenAIFromConfig(configAt(server.url.origin));
        const events = await drain(
            provider.stream({ model: "gpt-6.2-sol", messages: [{ role: "user", content: "hi" }] }),
        );
        expect(events[0]).toEqual({
            type: "model.fallback",
            from: "gpt-6.2-sol",
            to: "claude-sonnet-5",
            reason: "pool",
        });
    });
});

describe("registration", () => {
    test("is a provider id, keyless, unpriced, and sized from the OpenAI table", async () => {
        expect(PROVIDER_IDS).toContain("dario-openai");
        const provider = buildDarioOpenAIFromConfig(DEFAULT_CONFIG);
        expect(provider.id).toBe("dario-openai");
        expect(provider.capabilities.serverSideWebSearch).toBe(false);
        expect(lookupPricing("dario-openai", "gpt-5.6-sol")).toBeUndefined();
        expect(await provider.getContextSize("gpt-6-luna")).toBe(1_050_000);
    });
});
