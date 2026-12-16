import type { Config } from "../../config/index.ts";
import { resolveApiKey } from "../apiKey.ts";
import type { OpenAIRequestBody } from "../openai/adapt.ts";
import { createOpenAIProvider } from "../openai/index.ts";
import { OPENAI_CONTEXT_SIZES } from "../openai/models.ts";
import type { Provider } from "../types.ts";
import { DARIO_CONSUMER_HEADERS } from "./index.ts";
import { poolFallbackEvents } from "./poolFallback.ts";

export const DARIO_OPENAI_PROVIDER_ID = "dario-openai";

const PLACEHOLDER_KEY = "dario";

// What the ChatGPT Codex backend accepts on /responses, mirrored from dario's
// CODEX_SUPPORTED_FIELDS. It is not the public Responses API: it answers
// `400 {"detail":"Unsupported parameter: <name>"}` to temperature,
// max_output_tokens, metadata, service_tier, truncation and the cache-retention
// knobs, and dario forwards a /v1/responses body verbatim — it scrubs only on
// its translated routes. An allowlist, as dario's is, because a field Ye starts
// sending tomorrow must degrade one request's tuning, not 400 every request.
export const CODEX_BODY_FIELDS: readonly string[] = [
    "model",
    "input",
    "stream",
    "store",
    "instructions",
    "tools",
    "tool_choice",
    "parallel_tool_calls",
    "reasoning",
    "include",
    "prompt_cache_key",
    "text",
];

export const toCodexBody = (body: OpenAIRequestBody): OpenAIRequestBody => {
    const out: Record<string, unknown> = {};
    const source = body as unknown as Record<string, unknown>;
    for (const key of CODEX_BODY_FIELDS) {
        if (source[key] !== undefined) out[key] = source[key];
    }
    return out as unknown as OpenAIRequestBody;
};

export const chatGptContextSize = (model: string): number | undefined =>
    OPENAI_CONTEXT_SIZES[model.replace(/^(?:codex|chatgpt):/, "")];

// A ChatGPT plan through the same dario proxy: its /v1/responses route forwards
// the body as written to chatgpt.com/backend-api/codex on the stored ChatGPT
// seat. Keyless like the Claude side; DARIO_API_KEY only when the operator keyed
// the proxy.
//
// Three things differ from api.openai.com, and each is a parameter of the
// shared Responses provider rather than a copy of it: the body allowlist above;
// streaming always, because the backend has no batch mode and dario 400s a
// non-streaming /v1/responses request; and system text in `instructions`,
// which is where the Codex CLI and dario's own translators put it — the
// developer-message placement for gpt-6.2+ exists to land the prompt inside
// the per-token prompt cache, and dario moves it there itself only for API-key
// seats. store:false and `include: ["reasoning.encrypted_content"]` pass the
// allowlist, so encrypted reasoning still round-trips.
export const buildDarioOpenAIFromConfig = (config: Config): Provider => {
    const provCfg = config.providers[DARIO_OPENAI_PROVIDER_ID];
    if (!provCfg) {
        throw new Error("dario-openai provider missing from config.providers");
    }
    return createOpenAIProvider({
        apiKey: resolveApiKey(provCfg) ?? PLACEHOLDER_KEY,
        baseUrl: `${provCfg.baseUrl.replace(/\/+$/, "")}/v1`,
        id: DARIO_OPENAI_PROVIDER_ID,
        label: "ChatGPT via dario",
        contextSize: chatGptContextSize,
        headers: DARIO_CONSUMER_HEADERS,
        capabilities: {
            promptCache: true,
            toolUse: true,
            // Shares the OpenAI adapter, which does not send images yet.
            vision: false,
            // dario runs the plan's own search only for a Messages request
            // declaring web_search_20260209; /v1/responses goes through
            // untranslated, so WebSearch falls through to Brave/DuckDuckGo.
            serverSideWebSearch: false,
        },
        build: { systemAs: "instructions" },
        shapeBody: toCodexBody,
        alwaysStream: true,
        responseEvents: poolFallbackEvents,
    });
};
