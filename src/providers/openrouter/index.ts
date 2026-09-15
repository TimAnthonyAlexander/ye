import { FALLBACK_CONTEXT_WINDOW } from "../../config/index.ts";
import type { Config } from "../../config/index.ts";
import { resolveApiKey } from "../apiKey.ts";
import { classifyHttpError, networkError, streamError } from "../errors.ts";
import type { Provider, ProviderEvent, ProviderInput } from "../types.ts";
import { buildRequestBody } from "./adapt.ts";
import { formatOpenRouterError, parseBatch, parseStream } from "./stream.ts";

const DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
const APP_TITLE = "Ye";

export interface OpenRouterDeps {
    readonly apiKey: string;
    readonly baseUrl?: string;
    readonly referer?: string;
}

export const createOpenRouterProvider = (deps: OpenRouterDeps): Provider => {
    const baseUrl = deps.baseUrl ?? DEFAULT_BASE_URL;
    let modelSizeCache: Map<string, number> | null = null;

    const authHeaders: Record<string, string> = {
        Authorization: `Bearer ${deps.apiKey}`,
        "X-OpenRouter-Title": APP_TITLE,
    };
    if (deps.referer) {
        authHeaders["HTTP-Referer"] = deps.referer;
    }

    // The final usage chunk is normally sufficient, but OpenRouter completes
    // server-side tool accounting asynchronously. Its generation record is the
    // source of truth for the total charge (including server-tool fees).
    const reconcileGenerationCost = async (
        generationId: string | undefined,
        fallback: number | undefined,
    ): Promise<number | undefined> => {
        if (!generationId) return fallback;
        const url = `${baseUrl}/generation?${new URLSearchParams({ id: generationId }).toString()}`;
        // The generation row occasionally lands just after the final SSE
        // chunk. A pair of short retries avoids recording the pre-settlement
        // token subtotal without visibly delaying a completed response.
        for (const retryDelayMs of [0, 75, 200]) {
            if (retryDelayMs > 0) {
                await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs));
            }
            try {
                const res = await fetch(url, { headers: authHeaders });
                if (!res.ok) continue;
                const json = (await res.json()) as { data?: { total_cost?: unknown } };
                const total = json.data?.total_cost;
                if (typeof total === "number" && Number.isFinite(total) && total >= 0) {
                    return total;
                }
            } catch {
                // Continue to the next short retry. Accounting must never make
                // an otherwise successful model response fail.
            }
        }
        return fallback;
    };

    const reconcileUsage = async (event: ProviderEvent): Promise<ProviderEvent> => {
        if (event.type !== "usage") return event;
        const costUsd = await reconcileGenerationCost(
            event.usage.generationId,
            event.usage.costUsd,
        );
        return costUsd === event.usage.costUsd
            ? event
            : { ...event, usage: { ...event.usage, costUsd } };
    };

    const fetchAllModelSizes = async (): Promise<Map<string, number>> => {
        const res = await fetch(`${baseUrl}/models`, { headers: authHeaders });
        if (!res.ok) return new Map();
        const json = (await res.json()) as {
            data?: ReadonlyArray<{ id?: string; context_length?: number }>;
        };
        const map = new Map<string, number>();
        for (const m of json.data ?? []) {
            if (typeof m.id === "string" && typeof m.context_length === "number") {
                map.set(m.id, m.context_length);
            }
        }
        return map;
    };

    return {
        id: "openrouter",
        capabilities: {
            promptCache: true,
            toolUse: true,
            vision: false,
            serverSideWebSearch: true,
        },

        async *stream(input: ProviderInput): AsyncIterable<ProviderEvent> {
            const body = buildRequestBody(input);
            let res: Response;
            try {
                res = await fetch(`${baseUrl}/chat/completions`, {
                    method: "POST",
                    headers: { ...authHeaders, "Content-Type": "application/json" },
                    body: JSON.stringify(body),
                    signal: input.signal,
                });
            } catch (err) {
                if (input.signal?.aborted) {
                    yield { type: "stop", reason: "abort" };
                    return;
                }
                const msg = err instanceof Error ? err.message : String(err);
                yield { type: "stop", reason: "error", error: networkError(`network: ${msg}`) };
                return;
            }

            if (!res.ok) {
                const text = await res.text().catch(() => "");
                let msg = `OpenRouter ${res.status}`;
                try {
                    const json = JSON.parse(text) as {
                        error?: Parameters<typeof formatOpenRouterError>[0];
                    };
                    if (json.error) msg = `${msg}: ${formatOpenRouterError(json.error)}`;
                } catch {
                    if (text.length > 0) msg = `${msg}: ${text.slice(0, 500)}`;
                }
                yield {
                    type: "stop",
                    reason: "error",
                    error: classifyHttpError({
                        status: res.status,
                        body: text,
                        fallbackMessage: msg,
                    }),
                };
                return;
            }

            try {
                if (input.stream === false) {
                    for await (const event of parseBatch(res)) yield await reconcileUsage(event);
                } else {
                    for await (const event of parseStream(res)) yield await reconcileUsage(event);
                }
            } catch (err) {
                if (input.signal?.aborted) {
                    yield { type: "stop", reason: "abort" };
                    return;
                }
                const msg = err instanceof Error ? err.message : String(err);
                yield { type: "stop", reason: "error", error: streamError(`stream: ${msg}`) };
            }
        },

        async getContextSize(model: string): Promise<number> {
            try {
                if (!modelSizeCache) {
                    modelSizeCache = await fetchAllModelSizes();
                }
                return modelSizeCache.get(model) ?? FALLBACK_CONTEXT_WINDOW;
            } catch {
                return FALLBACK_CONTEXT_WINDOW;
            }
        },
    };
};

export class MissingApiKeyError extends Error {
    constructor(envVar: string) {
        super(`Missing API key. Set ${envVar} in your environment.`);
        this.name = "MissingApiKeyError";
    }
}

export const buildOpenRouterFromConfig = (config: Config): Provider => {
    const provCfg = config.providers["openrouter"];
    if (!provCfg) {
        throw new Error("openrouter provider missing from config.providers");
    }
    const apiKey = resolveApiKey(provCfg);
    if (!apiKey) {
        throw new MissingApiKeyError(provCfg.apiKeyEnv);
    }
    return createOpenRouterProvider({ apiKey, baseUrl: provCfg.baseUrl });
};
