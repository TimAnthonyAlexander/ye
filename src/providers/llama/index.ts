import { FALLBACK_CONTEXT_WINDOW } from "../../config/index.ts";
import type { Config } from "../../config/index.ts";
import { resolveApiKey } from "../apiKey.ts";
import type { OpenAIRequestBody } from "../openai/adapt.ts";
import { createOpenAIProvider } from "../openai/index.ts";
import type { Provider, ProviderInput } from "../types.ts";
import { findLlamaModel, type LlamaModel, normalizeLlamaUrl, probeLlama } from "./models.ts";

export const LLAMA_PROVIDER_ID = "llama";

// What llama-server reads from a /v1/responses body. The OpenAI-only fields
// (store, include, prompt-cache knobs, reasoning effort) are accepted and
// ignored today; an allowlist keeps a field Ye adds later from becoming a 400.
const LLAMA_BODY_FIELDS: readonly string[] = [
    "model",
    "input",
    "instructions",
    "stream",
    "max_output_tokens",
    "temperature",
    "tools",
    "tool_choice",
    "parallel_tool_calls",
];

// Internal calls (summaries, memory selection) ask for no reasoning. Thinking
// models like Qwen think by default and at ~11 tokens/s that is most of the
// call, so the chat template is told to skip it.
export const toLlamaBody = (body: OpenAIRequestBody, input: ProviderInput): OpenAIRequestBody => {
    const out: Record<string, unknown> = {};
    const source = body as unknown as Record<string, unknown>;
    for (const key of LLAMA_BODY_FIELDS) {
        if (source[key] !== undefined) out[key] = source[key];
    }
    if (input.providerOptions?.["reasoning"] === false) {
        out["chat_template_kwargs"] = { enable_thinking: false };
    }
    return out as unknown as OpenAIRequestBody;
};

// The server reads the whole prompt before it sends a byte: 16k tokens at
// ~70 tokens/s is four minutes, and a request queued behind another slot waits
// longer still.
const LLAMA_SLOW_START_MS = 600_000;

export const buildLlamaFromConfig = (config: Config): Provider => {
    const provCfg = config.providers[LLAMA_PROVIDER_ID];
    if (!provCfg) {
        throw new Error("llama provider missing from config.providers");
    }
    const root = normalizeLlamaUrl(provCfg.baseUrl);
    const apiKey = resolveApiKey(provCfg);
    const inner = createOpenAIProvider({
        ...(apiKey !== undefined ? { apiKey } : {}),
        baseUrl: `${root}/v1`,
        id: LLAMA_PROVIDER_ID,
        label: "llama-server",
        capabilities: {
            promptCache: true,
            toolUse: true,
            vision: false,
            serverSideWebSearch: false,
        },
        build: { systemAs: "instructions", strictTools: false },
        shapeBody: toLlamaBody,
    });

    let models: readonly LlamaModel[] | null = null;
    const served = async (): Promise<readonly LlamaModel[]> => {
        if (models !== null) return models;
        const probe = await probeLlama(root, apiKey);
        if (!probe.ok) return [];
        models = probe.models;
        return models;
    };

    return {
        ...inner,
        slowStartMs: LLAMA_SLOW_START_MS,
        async getContextSize(model: string): Promise<number> {
            return findLlamaModel(await served(), model)?.contextSize ?? FALLBACK_CONTEXT_WINDOW;
        },
    };
};

// The model a switch to llama starts on: whatever the server serves first.
export const firstLlamaModel = async (config: Config): Promise<string | undefined> => {
    const provCfg = config.providers[LLAMA_PROVIDER_ID];
    if (!provCfg) return undefined;
    const probe = await probeLlama(provCfg.baseUrl, resolveApiKey(provCfg));
    return probe.ok ? probe.models[0]?.id : undefined;
};
