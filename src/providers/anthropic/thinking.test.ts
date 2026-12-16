import { describe, expect, test } from "bun:test";
import { classifyHttpError, isRetryable } from "../errors.ts";
import type { Message, ProviderEvent, ProviderInput, ReasoningDetail } from "../types.ts";
import { buildRequest } from "./adapt.ts";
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

const thinkingReply = (opts: { signature?: string; fallback?: boolean } = {}) => [
    { type: "message_start", message: { usage: { input_tokens: 10 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "Plan: " },
    },
    {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "read it." },
    },
    ...(opts.signature !== undefined
        ? [
              {
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "signature_delta", signature: opts.signature },
              },
          ]
        : []),
    { type: "content_block_stop", index: 0 },
    {
        type: "content_block_start",
        index: 1,
        content_block: { type: "redacted_thinking", data: "ENC" },
    },
    { type: "content_block_stop", index: 1 },
    ...(opts.fallback
        ? [
              {
                  type: "content_block_start",
                  index: 2,
                  content_block: {
                      type: "fallback",
                      from: { model: "claude-opus-5-5" },
                      to: { model: "claude-opus-5" },
                  },
              },
          ]
        : []),
    {
        type: "content_block_start",
        index: 3,
        content_block: { type: "tool_use", id: "t1", name: "Read", input: {} },
    },
    {
        type: "content_block_delta",
        index: 3,
        delta: { type: "input_json_delta", partial_json: '{"path":"a.ts"}' },
    },
    { type: "content_block_stop", index: 3 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 50 } },
    { type: "message_stop" },
];

describe("Anthropic stream — thinking kept for replay", () => {
    test("signed thinking and redacted thinking come back in block order with the prefix hash", async () => {
        const events = await collect(
            parseStream(sseResponse(thinkingReply({ signature: "SIG" })), "H"),
        );
        expect(detailsOf(events)).toEqual([
            {
                type: "reasoning.text",
                text: "Plan: read it.",
                signature: "SIG",
                format: "anthropic-claude-v1",
                index: 0,
                prefixHash: "H",
            },
            {
                type: "reasoning.encrypted",
                data: "ENC",
                format: "anthropic-claude-v1",
                index: 1,
                prefixHash: "H",
            },
        ]);
    });

    test("a thinking block that never got its signature keeps nothing", async () => {
        const events = await collect(parseStream(sseResponse(thinkingReply()), "H"));
        expect(detailsOf(events)).toBeUndefined();
    });

    test("a reply that fell back to another model keeps nothing", async () => {
        const events = await collect(
            parseStream(sseResponse(thinkingReply({ signature: "SIG", fallback: true })), "H"),
        );
        expect(detailsOf(events)).toBeUndefined();
    });

    test("the batch parser keeps thinking the same way", async () => {
        const res = new Response(
            JSON.stringify({
                content: [
                    { type: "thinking", thinking: "Plan.", signature: "SIG" },
                    { type: "text", text: "Reading." },
                ],
                stop_reason: "end_turn",
                usage: { input_tokens: 1, output_tokens: 1 },
            }),
        );
        const events = await collect(parseBatch(res, "H"));
        expect(detailsOf(events)?.[0]).toMatchObject({ text: "Plan.", signature: "SIG" });
    });
});

const tools = [{ name: "Read", description: "read", parameters: { type: "object" } }];

const input = (messages: readonly Message[], overrides: Partial<ProviderInput> = {}) => ({
    model: "claude-opus-5-5",
    messages,
    tools,
    stream: true,
    ...overrides,
});

// Request 1, the reply it got, and the tool result: what request 2 sends.
const secondRequest = (system: string, overrides: Partial<ProviderInput> = {}) => {
    const first: Message[] = [
        { role: "system", content: "you are an agent" },
        { role: "user", content: "fix the bug" },
    ];
    const { prefixHash } = buildRequest(input(first));
    const reply: Message = {
        role: "assistant",
        content: "Reading.",
        tool_calls: [{ id: "t1", type: "function", function: { name: "Read", arguments: "{}" } }],
        reasoning_details: [
            {
                type: "reasoning.text",
                text: "Plan.",
                signature: "SIG",
                format: "anthropic-claude-v1",
                index: 0,
                prefixHash,
            },
        ],
    };
    const history: Message[] = [
        { role: "system", content: system },
        { role: "user", content: "fix the bug" },
        reply,
        { role: "tool", tool_call_id: "t1", content: "file text" },
    ];
    return buildRequest(input(history, overrides)).body;
};

describe("buildRequest — thinking replay", () => {
    test("thinking goes back in front of its reply while the prefix is unchanged", () => {
        const body = secondRequest("you are an agent");
        expect(body.messages[1]?.content).toEqual([
            { type: "thinking", thinking: "Plan.", signature: "SIG" },
            { type: "text", text: "Reading." },
            { type: "tool_use", id: "t1", name: "Read", input: {} },
        ]);
    });

    test("a changed system prompt keeps the thinking out", () => {
        const body = secondRequest("you are an agent, now in PLAN mode");
        expect(body.messages[1]?.content[0]?.type).toBe("text");
    });

    test("a call with reasoning off never carries the main chain's thinking", () => {
        const body = secondRequest("you are an agent", { providerOptions: { reasoning: false } });
        expect(body.messages[1]?.content[0]?.type).toBe("text");
    });

    test("thinking another provider stamped is never sent", () => {
        const history: Message[] = [
            { role: "user", content: "hi" },
            {
                role: "assistant",
                content: "hello",
                reasoning_details: [{ type: "reasoning.text", text: "x", signature: "S" }],
            },
            { role: "user", content: "again" },
        ];
        const body = buildRequest(input(history)).body;
        expect(body.messages[1]?.content).toEqual([{ type: "text", text: "hello" }]);
    });
});

describe("classifyHttpError — refused thinking", () => {
    test("a block bound to another conversation is a retryable thinking_invalid", () => {
        const err = classifyHttpError({
            status: 400,
            body: '{"error":{"message":"messages.1.content.0: The block is bound to a different conversation."}}',
            fallbackMessage: "bound",
        });
        expect(err.kind).toBe("thinking_invalid");
        expect(isRetryable(err)).toBe(true);
    });
});
