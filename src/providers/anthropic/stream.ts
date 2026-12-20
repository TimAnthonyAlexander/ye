import { classifyMidStreamError, refusalError } from "../errors.ts";
import { sseDataLines } from "../sse.ts";
import type {
    ProviderError,
    ProviderEvent,
    ProviderUsage,
    ReasoningDetail,
    StopReason,
} from "../types.ts";
import { ANTHROPIC_REASONING_FORMAT } from "./prefix.ts";

interface ToolUseAccumulator {
    id: string;
    name: string;
    args: string;
}

type ThinkingAccumulator =
    | { kind: "thinking"; text: string; signature?: string }
    | { kind: "redacted"; data: string };

// The reply's thinking, to be sent back in front of it on the next request
// (adapt.ts replayThinking). All of it or none: a thinking block without its
// signature (the reply was cut off inside it) cannot go back, and leaving out
// one block of a run invalidates the rest. Thinking from a reply that carries a
// `fallback` block is not kept either: the model that answered cannot read the
// declining model's thinking, and the turn has rules of its own.
const thinkingDetails = (
    blocks: ReadonlyMap<number, ThinkingAccumulator>,
    prefixHash: string | undefined,
): readonly ReasoningDetail[] | null => {
    if (prefixHash === undefined || blocks.size === 0) return null;
    const details: ReasoningDetail[] = [];
    for (const [index, b] of [...blocks].sort(([a], [z]) => a - z)) {
        if (b.kind === "redacted") {
            details.push({
                type: "reasoning.encrypted",
                data: b.data,
                format: ANTHROPIC_REASONING_FORMAT,
                index,
                prefixHash,
            });
            continue;
        }
        if (b.signature === undefined || b.signature.length === 0) return null;
        details.push({
            type: "reasoning.text",
            text: b.text,
            signature: b.signature,
            format: ANTHROPIC_REASONING_FORMAT,
            index,
            prefixHash,
        });
    }
    return details;
};

const thinkingBlockOf = (block: {
    type?: string;
    thinking?: string;
    signature?: string;
    data?: string;
}): ThinkingAccumulator | null => {
    if (block.type === "thinking") {
        return {
            kind: "thinking",
            text: block.thinking ?? "",
            ...(block.signature ? { signature: block.signature } : {}),
        };
    }
    if (block.type === "redacted_thinking" && typeof block.data === "string") {
        return { kind: "redacted", data: block.data };
    }
    return null;
};

interface AnthropicUsage {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
}

interface AnthropicStreamEvent {
    type: string;
    index?: number;
    content_block?: {
        type?: string;
        id?: string;
        name?: string;
        input?: unknown;
        thinking?: string;
        signature?: string;
        data?: string;
        from?: { model?: string };
        to?: { model?: string };
    };
    message?: {
        usage?: AnthropicUsage;
    };
    usage?: AnthropicUsage;
    delta?: {
        type?: string;
        text?: string;
        partial_json?: string;
        thinking?: string;
        signature?: string;
        stop_reason?: string;
        stop_sequence?: string | null;
        stop_details?: StopDetails | null;
    };
    error?: { type?: string; message?: string };
}

interface StopDetails {
    category?: string | null;
    explanation?: string | null;
}

const refusalFrom = (details: StopDetails | null | undefined): ProviderError =>
    refusalError(details?.category ?? null, details?.explanation ?? null);

// A `fallback` block marks where a declining model handed the reply to another.
// Both models must be named for it to mean anything to the user.
const fallbackEvent = (block: {
    from?: { model?: string };
    to?: { model?: string };
}): ProviderEvent | null =>
    block.from?.model && block.to?.model
        ? { type: "model.fallback", from: block.from.model, to: block.to.model }
        : null;

const buildUsage = (
    inputTokens: number,
    outputTokens: number,
    cacheCreation: number,
    cacheRead: number,
): ProviderUsage => {
    const usage: ProviderUsage = { inputTokens, outputTokens };
    return {
        ...usage,
        ...(cacheCreation > 0 ? { cacheCreationTokens: cacheCreation } : {}),
        ...(cacheRead > 0 ? { cacheReadTokens: cacheRead } : {}),
    };
};

const mapStopReason = (raw: string | null | undefined): StopReason => {
    switch (raw) {
        case "end_turn":
        case "stop_sequence":
        case "pause_turn":
            return "end_turn";
        case "tool_use":
            return "tool_use";
        case "max_tokens":
            return "max_tokens";
        case "refusal":
            return "error";
        default:
            return "end_turn";
    }
};

const safeParseJson = (raw: string): AnthropicStreamEvent | null => {
    try {
        return JSON.parse(raw) as AnthropicStreamEvent;
    } catch {
        return null;
    }
};

interface AnthropicBatchContentBlock {
    type?: string;
    text?: string;
    id?: string;
    name?: string;
    input?: unknown;
    thinking?: string;
    signature?: string;
    data?: string;
    from?: { model?: string };
    to?: { model?: string };
}

interface AnthropicBatchResponse {
    type?: string;
    content?: ReadonlyArray<AnthropicBatchContentBlock>;
    stop_reason?: string | null;
    stop_details?: StopDetails | null;
    usage?: AnthropicUsage;
    error?: { type?: string; message?: string };
}

// Synthesize a one-shot event sequence from a non-streamed JSON response.
// Used by the recovery layer's stream→batch fallback. `prefixHash` is the
// request's (adapt.ts buildRequest); without it no thinking is kept.
export async function* parseBatch(
    response: Response,
    prefixHash?: string,
): AsyncGenerator<ProviderEvent> {
    let json: AnthropicBatchResponse;
    try {
        json = (await response.json()) as AnthropicBatchResponse;
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        yield {
            type: "stop",
            reason: "error",
            error: classifyMidStreamError(`failed to parse non-streaming response: ${msg}`),
        };
        return;
    }

    if (json.error) {
        yield {
            type: "stop",
            reason: "error",
            error: classifyMidStreamError(json.error.message ?? "unknown provider error"),
        };
        return;
    }

    const stopReason = mapStopReason(json.stop_reason);
    // A tool call cut off at the output limit carries partial input; running it
    // reads to the model as a typo ("missing required arg"), not as a reply too
    // long, so it retries the same call. Dropped, as parseStream does, the turn
    // ends cut off and turn.ts tells the model why.
    const cutOff = stopReason === "max_tokens";

    // Tool calls the declining model made before a fallback never ran on the
    // model that answered; the API wants them omitted from history too.
    const content = json.content ?? [];
    const lastFallback = content.map((b) => b.type).lastIndexOf("fallback");
    const thinking = new Map<number, ThinkingAccumulator>();
    for (const [i, block] of content.entries()) {
        const t = thinkingBlockOf(block);
        if (t) {
            thinking.set(i, t);
            if (t.kind === "thinking" && t.text.length > 0) {
                yield { type: "reasoning.delta", text: t.text };
            }
            continue;
        }
        if (block.type === "text" && typeof block.text === "string" && block.text.length > 0) {
            yield { type: "text.delta", text: block.text };
        } else if (
            block.type === "tool_use" &&
            block.id &&
            block.name &&
            i > lastFallback &&
            !cutOff
        ) {
            yield { type: "tool_call", id: block.id, name: block.name, args: block.input ?? {} };
        } else if (block.type === "fallback") {
            const evt = fallbackEvent(block);
            if (evt) yield evt;
        }
    }

    const details =
        lastFallback === -1 && stopReason !== "error"
            ? thinkingDetails(thinking, prefixHash)
            : null;
    if (details) yield { type: "reasoning.complete", details };

    const u = json.usage;
    if (u && (typeof u.input_tokens === "number" || typeof u.output_tokens === "number")) {
        yield {
            type: "usage",
            usage: buildUsage(
                u.input_tokens ?? 0,
                u.output_tokens ?? 0,
                u.cache_creation_input_tokens ?? 0,
                u.cache_read_input_tokens ?? 0,
            ),
        };
    }

    yield json.stop_reason === "refusal"
        ? { type: "stop", reason: stopReason, error: refusalFrom(json.stop_details) }
        : { type: "stop", reason: stopReason };
}

// Anthropic SSE → Ye ProviderEvent stream.
// Event flow:
//   message_start → content_block_start (text) → content_block_delta (text_delta...)
//                 → content_block_stop → [more blocks at higher indexes]
//   message_delta (carries stop_reason) → message_stop
// tool_use blocks accumulate input via input_json_delta and are emitted at the
// end once stop_reason is known to be tool_use.
export async function* parseStream(
    response: Response,
    prefixHash?: string,
): AsyncGenerator<ProviderEvent> {
    const toolBlocks = new Map<number, ToolUseAccumulator>();
    const thinking = new Map<number, ThinkingAccumulator>();
    let sawFallback = false;
    let stopReason: StopReason = "end_turn";
    let errorPayload: ProviderError | undefined;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheCreation = 0;
    let cacheRead = 0;
    let sawUsage = false;

    for await (const data of sseDataLines(response)) {
        const evt = safeParseJson(data);
        if (!evt) continue;

        switch (evt.type) {
            case "message_start": {
                const u = evt.message?.usage;
                if (u) {
                    if (typeof u.input_tokens === "number") inputTokens = u.input_tokens;
                    if (typeof u.output_tokens === "number") outputTokens = u.output_tokens;
                    if (typeof u.cache_creation_input_tokens === "number")
                        cacheCreation = u.cache_creation_input_tokens;
                    if (typeof u.cache_read_input_tokens === "number")
                        cacheRead = u.cache_read_input_tokens;
                    sawUsage = true;
                }
                break;
            }
            case "content_block_start": {
                const idx = evt.index ?? 0;
                const cb = evt.content_block;
                const t = cb ? thinkingBlockOf(cb) : null;
                if (t) {
                    thinking.set(idx, t);
                } else if (cb && cb.type === "tool_use" && cb.id && cb.name) {
                    toolBlocks.set(idx, { id: cb.id, name: cb.name, args: "" });
                    yield { type: "tool_call.starting", id: cb.id, name: cb.name };
                } else if (cb && cb.type === "fallback") {
                    // Tool calls the declining model started never ran on the
                    // model that answered; the API wants them omitted from
                    // history, so they are not emitted at all.
                    toolBlocks.clear();
                    sawFallback = true;
                    const fb = fallbackEvent(cb);
                    if (fb) yield fb;
                }
                break;
            }
            case "content_block_delta": {
                const idx = evt.index ?? 0;
                const d = evt.delta;
                if (!d) break;
                if (d.type === "text_delta" && typeof d.text === "string" && d.text.length > 0) {
                    yield { type: "text.delta", text: d.text };
                } else if (
                    d.type === "thinking_delta" &&
                    typeof d.thinking === "string" &&
                    d.thinking.length > 0
                ) {
                    const acc = thinking.get(idx);
                    if (acc?.kind === "thinking") acc.text += d.thinking;
                    yield { type: "reasoning.delta", text: d.thinking };
                } else if (d.type === "signature_delta" && typeof d.signature === "string") {
                    const acc = thinking.get(idx);
                    if (acc?.kind === "thinking") acc.signature = d.signature;
                } else if (d.type === "input_json_delta" && typeof d.partial_json === "string") {
                    const acc = toolBlocks.get(idx);
                    if (acc) {
                        acc.args += d.partial_json;
                        yield { type: "tool_call.delta", id: acc.id };
                    }
                }
                // citations_delta is ignored.
                break;
            }
            case "message_delta": {
                const reason = evt.delta?.stop_reason;
                if (reason) stopReason = mapStopReason(reason);
                if (reason === "refusal") errorPayload = refusalFrom(evt.delta?.stop_details);
                const u = evt.usage;
                if (u) {
                    if (typeof u.output_tokens === "number") {
                        outputTokens = u.output_tokens;
                        sawUsage = true;
                    }
                    if (typeof u.input_tokens === "number") inputTokens = u.input_tokens;
                    if (typeof u.cache_creation_input_tokens === "number")
                        cacheCreation = u.cache_creation_input_tokens;
                    if (typeof u.cache_read_input_tokens === "number")
                        cacheRead = u.cache_read_input_tokens;
                }
                break;
            }
            case "error": {
                stopReason = "error";
                errorPayload = classifyMidStreamError(
                    evt.error?.message ?? "unknown provider error",
                );
                break;
            }
            // content_block_stop, ping, message_stop — no-op.
        }

        if (evt.type === "error") break;
    }

    const details =
        !sawFallback && stopReason !== "error" ? thinkingDetails(thinking, prefixHash) : null;
    if (details) yield { type: "reasoning.complete", details };

    if (stopReason === "tool_use") {
        for (const block of toolBlocks.values()) {
            let args: unknown;
            try {
                args = JSON.parse(block.args.length > 0 ? block.args : "{}");
            } catch {
                args = { _raw: block.args };
            }
            yield { type: "tool_call", id: block.id, name: block.name, args };
        }
    }

    if (sawUsage) {
        yield {
            type: "usage",
            usage: buildUsage(inputTokens, outputTokens, cacheCreation, cacheRead),
        };
    }

    yield errorPayload !== undefined
        ? { type: "stop", reason: stopReason, error: errorPayload }
        : { type: "stop", reason: stopReason };
}
