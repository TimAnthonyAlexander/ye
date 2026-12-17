import { describe, expect, test } from "bun:test";
import { classifyHttpError } from "../errors.ts";
import type { Message, ProviderEvent, ReasoningDetail } from "../types.ts";
import { buildRequestBody } from "./adapt.ts";
import { parseBatch, parseStream } from "./stream.ts";

const sseResponse = (chunks: readonly object[]): Response =>
    new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join(""), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
    });

const collect = async (gen: AsyncIterable<ProviderEvent>): Promise<readonly ProviderEvent[]> => {
    const out: ProviderEvent[] = [];
    for await (const evt of gen) out.push(evt);
    return out;
};

const detailsOf = (events: readonly ProviderEvent[]): readonly ReasoningDetail[] | undefined => {
    const evt = events.find((e) => e.type === "reasoning.complete");
    return evt?.type === "reasoning.complete" ? evt.details : undefined;
};

const reasoningItem = {
    type: "reasoning",
    id: "rs_1",
    encrypted_content: "ENC",
    summary: [{ type: "summary_text", text: "Read the file first." }],
};

const kept: readonly ReasoningDetail[] = [
    {
        type: "reasoning.encrypted",
        data: "ENC",
        id: "rs_1",
        format: "openai-responses-v1",
        index: 0,
    },
    {
        type: "reasoning.summary",
        summary: "Read the file first.",
        id: "rs_1",
        format: "openai-responses-v1",
        index: 0,
    },
];

describe("OpenAI stream — reasoning items kept for replay", () => {
    test("a streamed reasoning item is kept with its encrypted content and summary", async () => {
        const events = await collect(
            parseStream(
                sseResponse([
                    { type: "response.output_item.done", output_index: 0, item: reasoningItem },
                    { type: "response.completed", response: { status: "completed" } },
                ]),
            ),
        );
        expect(detailsOf(events)).toEqual(kept);
    });

    test("a reasoning item without encrypted content keeps nothing", async () => {
        const events = await collect(
            parseStream(
                sseResponse([
                    {
                        type: "response.output_item.done",
                        output_index: 0,
                        item: { type: "reasoning", id: "rs_1", summary: [] },
                    },
                    { type: "response.completed", response: { status: "completed" } },
                ]),
            ),
        );
        expect(detailsOf(events)).toBeUndefined();
    });

    test("the batch parser keeps reasoning items the same way", async () => {
        const res = new Response(JSON.stringify({ status: "completed", output: [reasoningItem] }));
        expect(detailsOf(await collect(parseBatch(res)))).toEqual(kept);
    });
});

describe("OpenAI buildRequestBody — reasoning replay", () => {
    test("reasoning, text and calls go back as the reply's output items, in order", () => {
        const reply: Message = {
            role: "assistant",
            content: "Reading it.",
            tool_calls: [
                { id: "call_1", type: "function", function: { name: "Read", arguments: "{}" } },
            ],
            reasoning_details: kept,
        };
        const body = buildRequestBody({
            model: "gpt-6",
            messages: [
                { role: "user", content: "fix it" },
                reply,
                { role: "tool", tool_call_id: "call_1", content: "text" },
            ],
        });
        expect(body.input).toEqual([
            { type: "message", role: "user", content: "fix it" },
            {
                type: "reasoning",
                id: "rs_1",
                encrypted_content: "ENC",
                summary: [{ type: "summary_text", text: "Read the file first." }],
            },
            { type: "message", role: "assistant", content: "Reading it." },
            {
                type: "function_call",
                id: "fc_1",
                call_id: "call_1",
                name: "Read",
                arguments: "{}",
            },
            { type: "function_call_output", call_id: "call_1", output: "text" },
        ]);
    });

    test("reasoning another provider stamped is not sent", () => {
        const body = buildRequestBody({
            model: "gpt-6",
            messages: [
                { role: "user", content: "hi" },
                {
                    role: "assistant",
                    content: "hello",
                    reasoning_details: [{ type: "reasoning.text", text: "x", signature: "S" }],
                },
            ],
        });
        expect(Array.isArray(body.input) && body.input.some((i) => i.type === "reasoning")).toBe(
            false,
        );
    });
});

describe("classifyHttpError — refused reasoning items", () => {
    test("a reasoning item that lost its following item is thinking_invalid", () => {
        const err = classifyHttpError({
            status: 400,
            body: "Item 'rs_1' of type 'reasoning' was provided without its required following item.",
            fallbackMessage: "x",
        });
        expect(err.kind).toBe("thinking_invalid");
    });

    test("llama-server's context overflow is prompt_too_long", () => {
        const err = classifyHttpError({
            status: 400,
            body: '{"error":{"code":400,"message":"request (20010 tokens) exceeds the available context size (16384 tokens), try increasing it","type":"exceed_context_size_error"}}',
            fallbackMessage: "x",
        });
        expect(err.kind).toBe("prompt_too_long");
    });
});

describe("OpenAI stream — function calls", () => {
    const item = {
        id: "fc_1",
        type: "function_call",
        call_id: "call_1",
        name: "Read",
        arguments: '{"path":"a.ts"}',
    };

    test("a call closed by both arguments.done and output_item.done is emitted once", async () => {
        const events = await collect(
            parseStream(
                sseResponse([
                    { type: "response.output_item.added", item: { ...item, arguments: "" } },
                    {
                        type: "response.function_call_arguments.delta",
                        item_id: "fc_1",
                        delta: item.arguments,
                    },
                    { type: "response.function_call_arguments.done", item_id: "fc_1" },
                    { type: "response.output_item.done", output_index: 0, item },
                    { type: "response.completed", response: { status: "completed" } },
                ]),
            ),
        );
        expect(events.filter((e) => e.type === "tool_call")).toEqual([
            { type: "tool_call", id: "call_1", name: "Read", args: { path: "a.ts" } },
        ]);
    });

    test("a call closed by output_item.done alone is emitted", async () => {
        const events = await collect(
            parseStream(
                sseResponse([
                    { type: "response.output_item.done", output_index: 0, item },
                    { type: "response.completed", response: { status: "completed" } },
                ]),
            ),
        );
        expect(events.filter((e) => e.type === "tool_call")).toEqual([
            { type: "tool_call", id: "call_1", name: "Read", args: { path: "a.ts" } },
        ]);
    });

    test("reasoning_text deltas stream as thinking", async () => {
        const events = await collect(
            parseStream(
                sseResponse([
                    { type: "response.reasoning_text.delta", delta: "hmm" },
                    { type: "response.completed", response: { status: "completed" } },
                ]),
            ),
        );
        expect(events).toContainEqual({ type: "reasoning.delta", text: "hmm" });
    });
});
