import { classifyMidStreamError } from "../errors.ts";
import { sseDataLines } from "../sse.ts";
import type { ProviderEvent, StopReason, ProviderError, ReasoningDetail } from "../types.ts";
import { OPENAI_REASONING_FORMAT } from "./adapt.ts";

interface ReasoningItem {
    readonly type?: string;
    readonly id?: string;
    readonly encrypted_content?: string;
    readonly summary?: readonly { readonly text?: string }[];
}

// One reasoning output item as details: its encrypted content, then its
// summary parts under the same id (openai/adapt.ts reasoningItemsOf rebuilds
// it). An item without encrypted content cannot be sent back statelessly.
const reasoningDetailsOf = (item: ReasoningItem, index: number): ReasoningDetail[] => {
    if (item.type !== "reasoning" || !item.id || !item.encrypted_content) return [];
    const base = { id: item.id, format: OPENAI_REASONING_FORMAT, index } as const;
    return [
        { type: "reasoning.encrypted", data: item.encrypted_content, ...base },
        ...(item.summary ?? []).map(
            (s): ReasoningDetail => ({ type: "reasoning.summary", summary: s.text ?? "", ...base }),
        ),
    ];
};

interface DoneItem extends ReasoningItem {
    readonly status?: string;
    readonly call_id?: string;
    readonly name?: string;
    readonly arguments?: string;
}

const toolCallEvent = (id: string, name: string, argsText: string): ProviderEvent => {
    let args: unknown;
    try {
        args = JSON.parse(argsText || "{}");
    } catch {
        args = { _raw: argsText };
    }
    return { type: "tool_call", id, name, args };
};

interface ToolCallAccumulator {
    id: string;
    call_id: string;
    name: string;
    args: string;
}

interface OpenAIUsage {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: {
        cached_tokens?: number;
    };
}

interface OpenAIEvent {
    type: string;
    delta?: string;
    call_id?: string;
    name?: string;
    args?: string;
    status?: string;
    error?: { message: string; code?: string };
    response?: {
        status: string;
        output?: any[];
        usage?: OpenAIUsage;
    };
}

const buildOpenAIUsageEvent = (u: OpenAIUsage): ProviderEvent | null => {
    const totalIn = u.input_tokens ?? 0;
    const out = u.output_tokens ?? 0;
    if (totalIn === 0 && out === 0) return null;
    const cached = u.input_tokens_details?.cached_tokens ?? 0;
    const billableIn = Math.max(0, totalIn - cached);
    return {
        type: "usage",
        usage: {
            inputTokens: billableIn,
            outputTokens: out,
            ...(cached > 0 ? { cacheReadTokens: cached } : {}),
        },
    };
};

const mapStopReason = (status?: string): StopReason => {
    switch (status) {
        case "completed":
            return "end_turn";
        case "incomplete":
            return "max_tokens";
        case "failed":
            return "error";
        default:
            return "end_turn";
    }
};

export async function* parseBatch(response: Response): AsyncGenerator<ProviderEvent> {
    let json: any;
    try {
        json = await response.json();
    } catch (err) {
        yield {
            type: "stop",
            reason: "error",
            error: classifyMidStreamError(`failed to parse non-streaming response: ${err}`),
        };
        return;
    }

    if (json.error) {
        yield {
            type: "stop",
            reason: "error",
            error: classifyMidStreamError(json.error.message),
        };
        return;
    }

    // Process output items
    if (Array.isArray(json.output)) {
        const reasoning = (json.output as ReasoningItem[]).flatMap(reasoningDetailsOf);
        if (reasoning.length > 0 && json.status !== "failed") {
            yield { type: "reasoning.complete", details: reasoning };
        }
        for (const item of json.output) {
            if (item.type === "message" && item.role === "assistant") {
                if (Array.isArray(item.content)) {
                    for (const part of item.content) {
                        if (part.type === "output_text") {
                            yield { type: "text.delta", text: part.text };
                        }
                    }
                }
            } else if (item.type === "function_call" && item.status !== "incomplete") {
                // An incomplete call was cut off at the output limit with
                // partial arguments; turn.ts tells the model instead.
                let args: unknown;
                try {
                    args = JSON.parse(item.arguments || "{}");
                } catch {
                    args = { _raw: item.arguments };
                }
                yield { type: "tool_call", id: item.call_id, name: item.name, args };
            }
        }
    }

    const u = json.usage as OpenAIUsage | undefined;
    if (u) {
        const ev = buildOpenAIUsageEvent(u);
        if (ev) yield ev;
    }

    yield { type: "stop", reason: mapStopReason(json.status) };
}

export async function* parseStream(response: Response): AsyncGenerator<ProviderEvent> {
    const toolCalls = new Map<string, ToolCallAccumulator>();
    const emitted = new Set<string>();
    let stopReason: StopReason = "end_turn";
    let errorPayload: ProviderError | undefined;
    let pendingUsage: OpenAIUsage | undefined;
    const reasoning: ReasoningDetail[] = [];

    for await (const data of sseDataLines(response)) {
        let event: OpenAIEvent;
        try {
            event = JSON.parse(data);
        } catch {
            continue;
        }

        switch (event.type) {
            case "response.output_text.delta":
                if (event.delta) {
                    yield { type: "text.delta", text: event.delta };
                }
                break;

            // llama-server streams the model's raw thinking as reasoning_text.
            case "response.reasoning_summary_text.delta":
            case "response.reasoning_text.delta":
                if (event.delta) {
                    yield { type: "reasoning.delta", text: event.delta };
                }
                break;

            case "response.output_item.added":
                // If it's a function call, start tracking it
                const item = (event as any).item;
                if (item?.type === "function_call") {
                    toolCalls.set(item.id, {
                        id: item.id,
                        call_id: item.call_id,
                        name: item.name,
                        args: "",
                    });
                }
                break;

            // llama-server ends a call with this alone, never with
            // function_call_arguments.done, so a call is emitted from whichever
            // of the two arrives first.
            case "response.output_item.done": {
                const done = event as { item?: DoneItem; output_index?: number };
                const item = done.item;
                if (item?.type === "function_call" && item.id && !emitted.has(item.id)) {
                    emitted.add(item.id);
                    if (item.status === "incomplete") break;
                    const acc = toolCalls.get(item.id);
                    yield toolCallEvent(
                        item.call_id ?? acc?.call_id ?? item.id,
                        item.name ?? acc?.name ?? "",
                        item.arguments ?? acc?.args ?? "",
                    );
                } else if (item) {
                    reasoning.push(...reasoningDetailsOf(item, done.output_index ?? 0));
                }
                break;
            }

            case "response.function_call_arguments.delta":
                const acc = toolCalls.get((event as any).item_id);
                if (acc && event.delta) {
                    acc.args += event.delta;
                    yield { type: "tool_call.delta", id: acc.call_id };
                }
                break;

            case "response.function_call_arguments.done":
                const finalAcc = toolCalls.get((event as any).item_id);
                if (finalAcc && !emitted.has(finalAcc.id)) {
                    emitted.add(finalAcc.id);
                    yield toolCallEvent(finalAcc.call_id, finalAcc.name, finalAcc.args);
                }
                break;

            case "response.failed":
                stopReason = "error";
                errorPayload = classifyMidStreamError(
                    (event as any).error?.message || "OpenAI Response Failed",
                );
                break;

            case "response.completed":
                stopReason = mapStopReason(event.response?.status);
                if (event.response?.usage) pendingUsage = event.response.usage;
                break;

            case "response.incomplete":
                stopReason = "max_tokens";
                break;

            case "error":
                stopReason = "error";
                errorPayload = classifyMidStreamError(event.error?.message || "Transport Error");
                break;
        }
    }

    if (reasoning.length > 0 && stopReason !== "error") {
        yield { type: "reasoning.complete", details: reasoning };
    }

    if (pendingUsage) {
        const ev = buildOpenAIUsageEvent(pendingUsage);
        if (ev) yield ev;
    }

    yield errorPayload !== undefined
        ? { type: "stop", reason: stopReason, error: errorPayload }
        : { type: "stop", reason: stopReason };
}
