import { describe, expect, test } from "bun:test";
import { isRetryable } from "../errors.ts";
import type { ProviderEvent } from "../types.ts";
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

const stopOf = (events: readonly ProviderEvent[]) => {
    const stop = events[events.length - 1];
    if (stop?.type !== "stop") throw new Error("last event is not stop");
    return stop;
};

describe("Anthropic parseStream — refusals", () => {
    test("a refusal stops with a non-retryable error naming the category", async () => {
        const events = await collect(
            parseStream(
                sseResponse([
                    { type: "message_start", message: { usage: { input_tokens: 10 } } },
                    {
                        type: "message_delta",
                        delta: {
                            stop_reason: "refusal",
                            stop_details: {
                                type: "refusal",
                                category: "cyber",
                                explanation: "Exploit development.",
                            },
                        },
                        usage: { output_tokens: 0 },
                    },
                    { type: "message_stop" },
                ]),
            ),
        );
        const stop = stopOf(events);
        expect(stop.reason).toBe("error");
        expect(stop.error?.kind).toBe("refusal");
        expect(stop.error?.message).toContain("cyber");
        expect(stop.error?.message).toContain("Exploit development.");
        expect(stop.error && isRetryable(stop.error)).toBe(false);
    });

    test("a refusal without stop_details still says the model declined", async () => {
        const events = await collect(
            parseStream(
                sseResponse([
                    { type: "message_delta", delta: { stop_reason: "refusal" } },
                    { type: "message_stop" },
                ]),
            ),
        );
        expect(stopOf(events).error?.message).toContain("declined");
    });

    test("batch responses carry the refusal too", async () => {
        const res = new Response(
            JSON.stringify({
                content: [],
                stop_reason: "refusal",
                stop_details: { category: "bio", explanation: null },
            }),
        );
        const stop = stopOf(await collect(parseBatch(res)));
        expect(stop.error?.kind).toBe("refusal");
        expect(stop.error?.message).toContain("bio");
    });
});

describe("Anthropic — a reply cut off at the output limit", () => {
    test("batch drops a tool call whose input was cut off", async () => {
        const res = new Response(
            JSON.stringify({
                content: [
                    { type: "text", text: "Writing the page" },
                    { type: "tool_use", id: "t1", name: "Write", input: { path: "a.html" } },
                ],
                stop_reason: "max_tokens",
                usage: { input_tokens: 10, output_tokens: 32000 },
            }),
        );
        const events = await collect(parseBatch(res));
        expect(events.filter((e) => e.type === "tool_call")).toHaveLength(0);
        expect(stopOf(events).reason).toBe("max_tokens");
    });

    test("batch still runs tool calls of a finished reply", async () => {
        const res = new Response(
            JSON.stringify({
                content: [{ type: "tool_use", id: "t1", name: "Read", input: { path: "a" } }],
                stop_reason: "tool_use",
            }),
        );
        const events = await collect(parseBatch(res));
        expect(events.filter((e) => e.type === "tool_call")).toHaveLength(1);
    });

    test("each argument chunk of a streamed tool call shows the stream is alive", async () => {
        const events = await collect(
            parseStream(
                sseResponse([
                    {
                        type: "content_block_start",
                        index: 0,
                        content_block: { type: "tool_use", id: "t1", name: "Write" },
                    },
                    {
                        type: "content_block_delta",
                        index: 0,
                        delta: { type: "input_json_delta", partial_json: '{"path":"a",' },
                    },
                    {
                        type: "content_block_delta",
                        index: 0,
                        delta: { type: "input_json_delta", partial_json: '"content":"b"}' },
                    },
                    { type: "message_delta", delta: { stop_reason: "tool_use" } },
                ]),
            ),
        );
        expect(events.filter((e) => e.type === "tool_call.delta")).toHaveLength(2);
        expect(events.filter((e) => e.type === "tool_call")).toEqual([
            { type: "tool_call", id: "t1", name: "Write", args: { path: "a", content: "b" } },
        ]);
    });
});

describe("Anthropic parseStream — server-side fallback", () => {
    test("a fallback block is emitted and drops tool calls made before it", async () => {
        const events = await collect(
            parseStream(
                sseResponse([
                    {
                        type: "content_block_start",
                        index: 0,
                        content_block: { type: "tool_use", id: "t1", name: "Bash" },
                    },
                    {
                        type: "content_block_start",
                        index: 1,
                        content_block: {
                            type: "fallback",
                            from: { model: "claude-opus-5-5" },
                            to: { model: "claude-opus-4-8" },
                        },
                    },
                    {
                        type: "content_block_start",
                        index: 2,
                        content_block: { type: "tool_use", id: "t2", name: "Read" },
                    },
                    {
                        type: "content_block_delta",
                        index: 2,
                        delta: { type: "input_json_delta", partial_json: '{"path":"a"}' },
                    },
                    { type: "message_delta", delta: { stop_reason: "tool_use" } },
                ]),
            ),
        );
        expect(events).toContainEqual({
            type: "model.fallback",
            from: "claude-opus-5-5",
            to: "claude-opus-4-8",
        });
        const calls = events.filter((e) => e.type === "tool_call");
        expect(calls).toEqual([{ type: "tool_call", id: "t2", name: "Read", args: { path: "a" } }]);
    });

    test("unknown block types (server tool results) are ignored", async () => {
        const events = await collect(
            parseStream(
                sseResponse([
                    {
                        type: "content_block_start",
                        index: 0,
                        content_block: { type: "code_execution_tool_result" },
                    },
                    {
                        type: "content_block_delta",
                        index: 1,
                        delta: { type: "text_delta", text: "- [A](https://a.example)" },
                    },
                    { type: "message_delta", delta: { stop_reason: "end_turn" } },
                ]),
            ),
        );
        expect(events.filter((e) => e.type === "text.delta")).toHaveLength(1);
        expect(stopOf(events).reason).toBe("end_turn");
    });
});
