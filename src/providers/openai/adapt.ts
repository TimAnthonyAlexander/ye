import { isSmallModel } from "../modelTier.ts";
import type { Message, ProviderInput, ToolDefinition } from "../types.ts";

export type OpenAIInputItem =
    | { type: "message"; role: string; content: string | OpenAIContentPart[] }
    | { type: "function_call"; id: string; call_id: string; name: string; arguments: string }
    | { type: "reasoning"; id: string; encrypted_content: string; summary: OpenAISummaryPart[] }
    | { type: "function_call_output"; call_id: string; output: string };

export type OpenAIContentPart = { type: "output_text"; text: string };
export type OpenAISummaryPart = { type: "summary_text"; text: string };

// The format the stream parser stamps on the reasoning items it keeps.
export const OPENAI_REASONING_FORMAT = "openai-responses-v1";

// The reasoning items a reply carried, rebuilt in the order it carried them.
// With `store: false` OpenAI keeps nothing between requests, so the encrypted
// reasoning is the only way the model sees its earlier thinking; without it
// every call reasons from scratch. OpenAI's guide: pass back "all output items
// from each response ... in their original order".
const reasoningItemsOf = (msg: Message): OpenAIInputItem[] => {
    const items: Extract<OpenAIInputItem, { type: "reasoning" }>[] = [];
    for (const d of msg.reasoning_details ?? []) {
        if (d.format !== OPENAI_REASONING_FORMAT || d.id === undefined) continue;
        if (d.type === "reasoning.encrypted") {
            items.push({ type: "reasoning", id: d.id, encrypted_content: d.data, summary: [] });
        } else if (d.type === "reasoning.summary") {
            items
                .find((i) => i.id === d.id)
                ?.summary.push({ type: "summary_text", text: d.summary });
        }
    }
    return items;
};

export interface OpenAIRequestBody {
    model: string;
    input: OpenAIInputItem[] | string;
    instructions?: string;
    stream?: boolean;
    max_output_tokens?: number;
    temperature?: number;
    parallel_tool_calls?: boolean;
    tool_choice?: string | object;
    tools?: OpenAITool[];
    reasoning?: { effort: string; summary?: string };
    store?: boolean;
    include?: string[];
    prompt_cache_key?: string;
    prompt_cache_retention?: string;
    prompt_cache_options?: { mode: "implicit" | "explicit"; ttl: "30m" | "12h" };
    // llama-server only: passed to the model's chat template.
    chat_template_kwargs?: Record<string, unknown>;
}

interface GptVersion {
    readonly major: number;
    readonly minor: number;
}

// Every request-shape decision below is a version threshold, and three regexes
// drifting out of step is how 5.6 ended up matched as a 5.1-era model. `gpt-5`
// and `gpt-5-mini` are 5.0; ids outside the gpt-N family (codex-mini-latest)
// parse to null.
export const parseGptVersion = (model: string): GptVersion | null => {
    // dario's forced-route prefixes (`codex:`, `chatgpt:`) name the same model.
    const m = /^(?:codex:|chatgpt:)?gpt-(\d+)(?:\.(\d+))?/.exec(model);
    if (!m) return null;
    return { major: Number(m[1]), minor: m[2] === undefined ? 0 : Number(m[2]) };
};

const MIN_REASONING_OUTPUT = 1024;

const atLeast = (v: GptVersion | null, major: number, minor: number): boolean =>
    v !== null && (v.major > major || (v.major === major && v.minor >= minor));

// An allowlist, not a denylist: every reasoning family since gpt-5 rejects
// temperature with a 400, so a model nobody has listed yet must not get it.
const acceptsSampling = (v: GptVersion | null): boolean => v !== null && v.major < 5;

const isReasoningModel = (model: string, v: GptVersion | null): boolean =>
    atLeast(v, 5, 0) || model.startsWith("codex-mini");

// gpt-5.6 replaced the effort ladder: none and minimal are gone, xhigh and max
// arrived. Older reasoning models top out at high.
const NEW_EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];
const OLD_EFFORTS: readonly string[] = ["minimal", "low", "medium", "high"];

const clampEffort = (effort: string, v: GptVersion | null): string => {
    if (atLeast(v, 5, 6)) return NEW_EFFORTS.includes(effort) ? effort : "low";
    if (OLD_EFFORTS.includes(effort) || effort === "none") return effort;
    return "high";
};

export interface OpenAITool {
    type: "function";
    name: string;
    description: string;
    strict?: boolean;
    parameters: object;
}

const makeStrict = (schema: any): any => {
    if (!schema || typeof schema !== "object") return schema;

    if (schema.type === "object") {
        const properties = schema.properties ?? {};
        const required = Object.keys(properties);

        const newProps: any = {};
        for (const [key, value] of Object.entries(properties)) {
            newProps[key] = makeStrict(value);
        }

        return {
            ...schema,
            properties: newProps,
            required,
            additionalProperties: false,
        };
    }

    if (schema.type === "array" && schema.items) {
        return {
            ...schema,
            items: makeStrict(schema.items),
        };
    }

    return schema;
};

const toOpenAITool = (t: ToolDefinition, strictTools: boolean): OpenAITool =>
    t.strict === false || !strictTools
        ? {
              type: "function",
              name: t.name,
              description: t.description,
              strict: false,
              parameters: t.parameters,
          }
        : {
              type: "function",
              name: t.name,
              description: t.description,
              strict: true,
              parameters: makeStrict(t.parameters),
          };

export interface BuildOptions {
    // Where system text goes. "auto" follows the model version (a leading
    // developer message from gpt-6.2, `instructions` before); "instructions"
    // always uses the top-level field, which is what the ChatGPT Codex backend
    // receives from the Codex CLI and from dario's own translators.
    readonly systemAs?: "auto" | "instructions";
    // False sends every schema as written. Strict mode makes every property
    // required, and a server that turns the schema into a grammar (llama.cpp)
    // would then force the model to fill each optional argument.
    readonly strictTools?: boolean;
}

export const buildRequestBody = (
    input: ProviderInput,
    build: BuildOptions = {},
): OpenAIRequestBody => {
    const version = parseGptVersion(input.model);
    const messages: OpenAIInputItem[] = [];
    let instructions: string | undefined;

    for (const msg of input.messages) {
        if (msg.role === "system") {
            // Responses API uses instructions param for system-level context.
            // If multiple system messages exist, we concatenate them.
            instructions = instructions ? `${instructions}\n\n${msg.content}` : (msg.content ?? "");
            continue;
        }

        if (msg.role === "user") {
            messages.push({
                type: "message",
                role: "user",
                content: msg.content ?? "",
            });
        } else if (msg.role === "assistant") {
            messages.push(...reasoningItemsOf(msg));
            if (msg.tool_calls) {
                // Text written before the calls is its own output item, ahead
                // of them, as the reply carried it.
                if (msg.content) {
                    messages.push({ type: "message", role: "assistant", content: msg.content });
                }
                // OpenAI Responses API uses function_call items in output/input.
                for (const tc of msg.tool_calls) {
                    messages.push({
                        type: "function_call",
                        id: tc.id.startsWith("call_")
                            ? tc.id.replace("call_", "fc_")
                            : `fc_${tc.id}`,
                        call_id: tc.id,
                        name: tc.function.name,
                        arguments: tc.function.arguments,
                    });
                }
            } else {
                messages.push({
                    type: "message",
                    role: "assistant",
                    content: msg.content ?? "",
                });
            }
        } else if (msg.role === "tool") {
            messages.push({
                type: "function_call_output",
                call_id: msg.tool_call_id ?? "",
                output: msg.content ?? "",
            });
        }
    }

    const body: OpenAIRequestBody = {
        model: input.model,
        input: messages,
        stream: input.stream !== false,
        store: false, // Default to no server-side storage for Ye
        include: ["reasoning.encrypted_content"],
    };

    // From gpt-6.2 the top-level `instructions` are appended after the input
    // and never cached, so the ~17k-token system prompt would be billed in full
    // on every turn. A leading developer message keeps it in the cached prefix.
    if (instructions && build.systemAs !== "instructions" && atLeast(version, 6, 2)) {
        messages.unshift({ type: "message", role: "developer", content: instructions });
    } else if (instructions) {
        body.instructions = instructions;
    }

    if (input.tools && input.tools.length > 0) {
        body.tools = input.tools.map((t) => toOpenAITool(t, build.strictTools !== false));
        body.parallel_tool_calls = true;
    }

    if (input.maxTokens !== undefined) body.max_output_tokens = input.maxTokens;

    // Pin requests with the same prefix to the same cache shard. Without this,
    // OpenAI's load balancer routes successive requests to different shards
    // and the first 2-3 calls of every session miss the cache despite an
    // identical prefix. See OpenAI's "Prompt Caching 201" cookbook.
    if (input.cacheKey) body.prompt_cache_key = input.cacheKey;

    // Extended retention keeps the prefix cached across sessions on the same
    // project instead of each one cold-starting it. gpt-5.1 through 5.5 take
    // `prompt_cache_retention: "24h"` (5.5 requires it); 5.6 replaced that
    // parameter with `prompt_cache_options`, whose longest TTL is 12h. gpt-5.0
    // and older 400 on either, so they get neither.
    if (atLeast(version, 5, 6)) {
        body.prompt_cache_options = { mode: "implicit", ttl: "12h" };
    } else if (atLeast(version, 5, 1)) {
        body.prompt_cache_retention = "24h";
    }

    if (input.temperature !== undefined && acceptsSampling(version)) {
        body.temperature = input.temperature;
    }

    if (!isReasoningModel(input.model, version)) return body;

    // Precedence: an explicit `reasoningEffort` → `reasoning: false` (internal
    // calls; "low" is the floor every reasoning family accepts, codex-mini
    // included) → the configured `effort` → the per-size default. "mini"/"nano"
    // variants default to low because small reasoning models over-plan and loop
    // at medium or above under tool-heavy work.
    const opts = input.providerOptions ?? {};
    const explicit = opts["reasoningEffort"];
    const configured = opts["effort"];
    const effort =
        typeof explicit === "string"
            ? clampEffort(explicit, version)
            : opts["reasoning"] === false
              ? "low"
              : typeof configured === "string"
                ? clampEffort(configured, version)
                : isSmallModel(input.model)
                  ? "low"
                  : "medium";
    body.reasoning = { effort, summary: "auto" };
    // Reasoning tokens count against max_output_tokens and no effort turns
    // reasoning off, so a 32-token title cap would end before any text.
    if (body.max_output_tokens !== undefined && body.max_output_tokens < MIN_REASONING_OUTPUT) {
        body.max_output_tokens = MIN_REASONING_OUTPUT;
    }

    return body;
};
