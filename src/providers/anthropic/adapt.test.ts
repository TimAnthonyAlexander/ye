import { describe, expect, test } from "bun:test";
import type { Message, ProviderInput } from "../types.ts";
import { buildRequestBody } from "./adapt.ts";

const baseInput = (
    messages: readonly Message[],
    overrides: Partial<ProviderInput> = {},
): ProviderInput => ({
    model: "claude-sonnet-4-6",
    messages,
    stream: true,
    ...overrides,
});

describe("buildRequestBody — cache_control breakpoints", () => {
    test("system prompt carries cache_control", () => {
        const body = buildRequestBody(
            baseInput([
                { role: "system", content: "you are an agent" },
                { role: "user", content: "hi" },
            ]),
        );
        expect(body.system?.[0]?.cache_control).toEqual({ type: "ephemeral" });
    });

    test("main and memory blocks are both marked, within the API's four breakpoints", () => {
        const body = buildRequestBody(
            baseInput(
                [
                    { role: "system", content: "main prompt" },
                    { role: "system", content: "# Auto-memory" },
                    { role: "user", content: "hi" },
                ],
                { tools: [{ name: "Read", description: "read", parameters: { type: "object" } }] },
            ),
        );
        expect(body.system?.map((b) => b.cache_control)).toEqual([
            { type: "ephemeral" },
            { type: "ephemeral" },
        ]);
        expect((JSON.stringify(body).match(/"cache_control"/g) ?? []).length).toBe(4);
    });

    test("last tool in tools array carries cache_control; earlier tools do not", () => {
        const body = buildRequestBody(
            baseInput([{ role: "user", content: "hi" }], {
                tools: [
                    { name: "Read", description: "read", parameters: { type: "object" } },
                    { name: "Edit", description: "edit", parameters: { type: "object" } },
                    { name: "Write", description: "write", parameters: { type: "object" } },
                ],
            }),
        );
        expect(body.tools).toHaveLength(3);
        const tools = body.tools as Array<{ cache_control?: { type: "ephemeral" } }>;
        expect(tools[0]?.cache_control).toBeUndefined();
        expect(tools[1]?.cache_control).toBeUndefined();
        expect(tools[2]?.cache_control).toEqual({ type: "ephemeral" });
    });

    test("no cache_control set when tools array is absent", () => {
        const body = buildRequestBody(baseInput([{ role: "user", content: "hi" }]));
        expect(body.tools).toBeUndefined();
    });

    test("last message's text block carries cache_control", () => {
        const body = buildRequestBody(baseInput([{ role: "user", content: "hi" }]));
        expect(body.messages).toHaveLength(1);
        const lastMsg = body.messages[0];
        expect(Array.isArray(lastMsg?.content)).toBe(true);
        const content = lastMsg?.content as Array<{
            type: string;
            text?: string;
            cache_control?: { type: "ephemeral" };
        }>;
        expect(content[0]?.type).toBe("text");
        expect(content[0]?.text).toBe("hi");
        expect(content[0]?.cache_control).toEqual({ type: "ephemeral" });
    });

    test("multi-turn: cache_control lands on the last block of the last message only", () => {
        const body = buildRequestBody(
            baseInput([
                { role: "user", content: "first" },
                { role: "assistant", content: "answer" },
                { role: "user", content: "second" },
            ]),
        );
        // user / assistant / user
        expect(body.messages).toHaveLength(3);
        const first = body.messages[0];
        const last = body.messages[2];
        // User text is always a block array, so the same message reads the
        // same whether or not it is the last one; only the last is marked.
        expect(first?.content).toEqual([{ type: "text", text: "first" }]);
        const lastContent = last?.content as Array<{ cache_control?: { type: "ephemeral" } }>;
        expect(lastContent[0]?.cache_control).toEqual({ type: "ephemeral" });
    });

    test("tool_result loop: cache_control lands on the last tool_result block", () => {
        const body = buildRequestBody(
            baseInput([
                { role: "user", content: "do it" },
                {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                        { id: "t1", type: "function", function: { name: "Read", arguments: "{}" } },
                        {
                            id: "t2",
                            type: "function",
                            function: { name: "Glob", arguments: "{}" },
                        },
                    ],
                },
                { role: "tool", tool_call_id: "t1", content: "file contents" },
                { role: "tool", tool_call_id: "t2", content: "matches" },
            ]),
        );
        // user "do it" / assistant tool_uses / user(merged tool_results)
        const last = body.messages[body.messages.length - 1];
        const blocks = last?.content as Array<{
            type: string;
            tool_use_id?: string;
            cache_control?: { type: "ephemeral" };
        }>;
        expect(blocks).toHaveLength(2);
        expect(blocks[0]?.cache_control).toBeUndefined();
        expect(blocks[1]?.cache_control).toEqual({ type: "ephemeral" });
        expect(blocks[1]?.tool_use_id).toBe("t2");
    });

    test("breakpoint count stays within Anthropic's max of 4 (system + last tool + last block)", () => {
        const body = buildRequestBody(
            baseInput(
                [
                    { role: "system", content: "sys" },
                    { role: "user", content: "hi" },
                ],
                {
                    tools: [
                        { name: "Read", description: "read", parameters: { type: "object" } },
                        { name: "Edit", description: "edit", parameters: { type: "object" } },
                    ],
                },
            ),
        );
        let count = 0;
        for (const blk of body.system ?? []) {
            if (blk.cache_control) count += 1;
        }
        for (const t of body.tools ?? []) {
            if ((t as { cache_control?: unknown }).cache_control) count += 1;
        }
        for (const m of body.messages ?? []) {
            if (Array.isArray(m.content)) {
                for (const blk of m.content) {
                    if (blk.type === "text" || blk.type === "tool_result") {
                        if ((blk as { cache_control?: unknown }).cache_control) count += 1;
                    }
                }
            }
        }
        expect(count).toBe(3);
        expect(count).toBeLessThanOrEqual(4);
    });
});

// Anthropic answers a cache_control on an empty text block with a
// non-retryable 400 — "messages.N.content.0.text: cache_control cannot be set
// for empty text blocks" — which ends the turn outright. Verified against the
// live API: whitespace-only counts as empty, and the block only has to be the
// one carrying the marker.
describe("buildRequestBody — empty text blocks", () => {
    const markedBlocks = (body: ReturnType<typeof buildRequestBody>) =>
        body.messages.flatMap((m) =>
            Array.isArray(m.content)
                ? m.content.filter((b) => (b as { cache_control?: unknown }).cache_control)
                : [],
        );

    test("an empty trailing user message never carries a cache breakpoint", () => {
        const body = buildRequestBody(
            baseInput([
                { role: "user", content: "first" },
                { role: "assistant", content: "answer" },
                { role: "user", content: "" },
            ]),
        );
        for (const block of markedBlocks(body)) {
            expect((block as { text?: string }).text?.trim().length ?? 0).toBeGreaterThan(0);
        }
    });

    test("a whitespace-only trailing user message never carries a cache breakpoint", () => {
        const body = buildRequestBody(
            baseInput([
                { role: "user", content: "first" },
                { role: "assistant", content: "answer" },
                { role: "user", content: "   \n  " },
            ]),
        );
        for (const block of markedBlocks(body)) {
            expect((block as { text?: string }).text?.trim().length ?? 0).toBeGreaterThan(0);
        }
    });

    test("a null-content user message never becomes an empty text block", () => {
        const body = buildRequestBody(
            baseInput([
                { role: "user", content: "first" },
                { role: "assistant", content: "answer" },
                { role: "user", content: null },
            ]),
        );
        for (const m of body.messages) {
            if (!Array.isArray(m.content)) continue;
            for (const block of m.content) {
                if (block.type !== "text") continue;
                expect(block.text.trim().length).toBeGreaterThan(0);
            }
        }
    });

    test("empty user messages are dropped, not sent as empty blocks", () => {
        const body = buildRequestBody(
            baseInput([
                { role: "user", content: "" },
                { role: "user", content: "real question" },
            ]),
        );
        expect(body.messages).toHaveLength(1);
        const content = body.messages[0]?.content as Array<{ text?: string }>;
        expect(content[0]?.text).toBe("real question");
    });

    test("the breakpoint walks back past an empty trailing block to the last real one", () => {
        const body = buildRequestBody(
            baseInput([
                { role: "assistant", content: null, tool_calls: [] },
                { role: "tool", tool_call_id: "t1", content: "tool output" },
                { role: "user", content: "" },
            ]),
        );
        const marked = markedBlocks(body);
        expect(marked).toHaveLength(1);
        expect(marked[0]?.type).toBe("tool_result");
    });

    // Dropping the tail is only half the job: Anthropic rejects a request that
    // ends on an assistant message ("does not support assistant message
    // prefill") and a request with no messages at all.
    test("dropping an empty tail never leaves the request ending on an assistant message", () => {
        const body = buildRequestBody(
            baseInput([
                { role: "user", content: "do the thing" },
                { role: "assistant", content: "on it" },
                { role: "user", content: "" },
            ]),
        );
        expect(body.messages[body.messages.length - 1]?.role).toBe("user");
        expect(markedBlocks(body)).toHaveLength(1);
    });

    test("a lone empty user message still produces a valid single-message request", () => {
        const body = buildRequestBody(baseInput([{ role: "user", content: "" }]));
        expect(body.messages).toHaveLength(1);
        expect(body.messages[0]?.role).toBe("user");
        const content = body.messages[0]?.content as Array<{ text?: string }>;
        expect(content[0]?.text?.trim().length ?? 0).toBeGreaterThan(0);
    });

    test("an ordinary user tail is left alone — no marker is appended", () => {
        const body = buildRequestBody(
            baseInput([
                { role: "user", content: "first" },
                { role: "assistant", content: "answer" },
                { role: "user", content: "second" },
            ]),
        );
        expect(body.messages).toHaveLength(3);
        const content = body.messages[2]?.content as Array<{ text?: string }>;
        expect(content[0]?.text).toBe("second");
    });

    test("a whitespace-only system prompt is not sent as a marked system block", () => {
        const body = buildRequestBody(
            baseInput([
                { role: "system", content: "  " },
                { role: "user", content: "hi" },
            ]),
        );
        expect(body.system).toBeUndefined();
    });
});

describe("buildRequestBody — temperature stripping", () => {
    test("does not include temperature for Claude Opus 4.7", () => {
        const body = buildRequestBody(
            baseInput([{ role: "user", content: "hi" }], {
                model: "claude-opus-4-7",
                temperature: 0.7,
            }),
        );
        expect(body.temperature).toBeUndefined();
    });

    test("does not include temperature for Claude Opus 4.8", () => {
        const body = buildRequestBody(
            baseInput([{ role: "user", content: "hi" }], {
                model: "claude-opus-4-8",
                temperature: 0.7,
            }),
        );
        expect(body.temperature).toBeUndefined();
    });

    test("includes temperature for Sonnet 4.6 when thinking is off", () => {
        const body = buildRequestBody(
            baseInput([{ role: "user", content: "hi" }], {
                model: "claude-sonnet-4-6",
                temperature: 0.7,
                providerOptions: { reasoning: false },
            }),
        );
        expect(body.temperature).toBe(0.7);
    });

    test("drops temperature for Sonnet 4.6 when thinking is on", () => {
        const body = buildRequestBody(
            baseInput([{ role: "user", content: "hi" }], {
                model: "claude-sonnet-4-6",
                temperature: 0.7,
            }),
        );
        expect(body.temperature).toBeUndefined();
    });
});

describe("buildRequestBody — thinking and effort per model", () => {
    const body = (model: string, providerOptions?: Readonly<Record<string, unknown>>) =>
        buildRequestBody(
            baseInput([{ role: "user", content: "hi" }], {
                model,
                maxTokens: 16_384,
                ...(providerOptions ? { providerOptions } : {}),
            }),
        );

    test("Opus 4.8 gets adaptive thinking, a summarized display, and effort high", () => {
        const b = body("claude-opus-4-8");
        expect(b.thinking).toEqual({ type: "adaptive", display: "summarized" });
        expect(b.output_config).toEqual({ effort: "high" });
    });

    test("Opus 5.5 and Haiku 5.5 get effort high explicitly (their server default is medium)", () => {
        expect(body("claude-opus-5-5").output_config).toEqual({ effort: "high" });
        expect(body("claude-haiku-5-5").output_config).toEqual({ effort: "high" });
    });

    test("the 4.6 line gets adaptive thinking without display", () => {
        expect(body("claude-sonnet-4-6").thinking).toEqual({ type: "adaptive" });
        expect(body("claude-opus-4-6").thinking).toEqual({ type: "adaptive" });
    });

    test("configured effort is sent and clamped to what the model accepts", () => {
        expect(body("claude-opus-4-8", { effort: "xhigh" }).output_config).toEqual({
            effort: "xhigh",
        });
        expect(body("claude-sonnet-4-6", { effort: "xhigh" }).output_config).toEqual({
            effort: "high",
        });
    });

    test("Haiku 4.5 gets neither thinking nor effort", () => {
        const b = body("claude-haiku-4-5", { effort: "max" });
        expect(b.thinking).toBeUndefined();
        expect(b.output_config).toBeUndefined();
    });

    test("dario's [1m] ids and dated ids resolve to their base model", () => {
        expect(body("claude-opus-5-5[1m]").thinking?.type).toBe("adaptive");
        expect(body("claude-haiku-4-5-20251001").thinking).toBeUndefined();
    });

    test("an unlisted 5.x model gets adaptive thinking and is never sent disabled", () => {
        expect(body("claude-opus-5-7").thinking?.type).toBe("adaptive");
        expect(body("claude-opus-5-7", { reasoning: false }).thinking).toBeUndefined();
    });
});

describe("buildRequestBody — reasoning off maps to the cheapest valid setting", () => {
    const off = (model: string) =>
        buildRequestBody(
            baseInput([{ role: "user", content: "title this" }], {
                model,
                maxTokens: 32,
                temperature: 0,
                providerOptions: { reasoning: false },
            }),
        );

    test("disabled where the model accepts it, always at effort low", () => {
        for (const model of [
            "claude-opus-4-8",
            "claude-opus-4-7",
            "claude-opus-5",
            "claude-sonnet-5",
            "claude-haiku-5-5",
            "claude-sonnet-4-6",
        ]) {
            const b = off(model);
            expect(b.thinking).toEqual({ type: "disabled" });
            expect(b.output_config).toEqual({ effort: "low" });
            expect(b.max_tokens).toBe(32);
        }
    });

    test("Sonnet 5.5 uses between_tools with no other field", () => {
        const b = off("claude-sonnet-5-5");
        expect(b.thinking).toEqual({ type: "between_tools" });
        expect(b.output_config).toEqual({ effort: "low" });
    });

    test("Opus 5.5 and Fable omit thinking, run at effort low, and keep room to answer", () => {
        for (const model of ["claude-opus-5-5", "claude-fable-5-2", "claude-fable-5-1"]) {
            const b = off(model);
            expect(b.thinking).toBeUndefined();
            expect(b.output_config).toEqual({ effort: "low" });
            expect(b.max_tokens).toBe(1024);
            expect(b.temperature).toBeUndefined();
        }
    });

    test("Haiku 4.5 keeps the plain request it always had", () => {
        const b = off("claude-haiku-4-5");
        expect(b.thinking).toBeUndefined();
        expect(b.output_config).toBeUndefined();
        expect(b.temperature).toBe(0);
    });
});

describe("buildRequestBody — server-side fallbacks", () => {
    const withFallbacks = (model: string, serverFallbacks: boolean) =>
        buildRequestBody(baseInput([{ role: "user", content: "hi" }], { model }), {
            serverFallbacks,
        });

    test("sent for the models that support it when the provider opts in", () => {
        for (const model of [
            "claude-opus-5-5",
            "claude-opus-5",
            "claude-sonnet-5-5",
            "claude-fable-5-2",
            "claude-fable-5-1",
        ]) {
            expect(withFallbacks(model, true).fallbacks).toBe("default");
        }
    });

    test("never sent for other models or without the opt-in (dario)", () => {
        expect(withFallbacks("claude-opus-4-8", true).fallbacks).toBeUndefined();
        expect(withFallbacks("claude-haiku-5-5", true).fallbacks).toBeUndefined();
        expect(withFallbacks("claude-opus-5-5", false).fallbacks).toBeUndefined();
    });
});
