import { FALLBACK_CONTEXT_WINDOW } from "../../config/index.ts";
import type { Config } from "../../config/index.ts";
import { resolveApiKey } from "../apiKey.ts";
import { classifyHttpError, networkError, streamError } from "../errors.ts";
import type { Provider, ProviderCapabilities, ProviderEvent, ProviderInput } from "../types.ts";
import { type BuildOptions, buildRequestBody, type OpenAIRequestBody } from "./adapt.ts";
import { parseBatch, parseStream } from "./stream.ts";
import { OPENAI_CONTEXT_SIZES } from "./models.ts";

const DEFAULT_BASE_URL = "https://api.openai.com/v1";

export const OPENAI_CAPABILITIES: ProviderCapabilities = {
    promptCache: true,
    toolUse: true,
    // The models see images; the adapter does not send them yet.
    vision: false,
    // Hosted web_search exists but is not wired in Ye yet.
    serverSideWebSearch: false,
};

// Anything that speaks the Responses API shares this adapter and stream parser;
// the fields below are where one differs. Defaults reproduce api.openai.com.
export interface OpenAIDeps {
    // Absent sends no Authorization header (a local llama-server without --api-key).
    readonly apiKey?: string;
    readonly baseUrl?: string;
    readonly id?: string;
    // Prefix for HTTP error messages ("OpenAI 400: …").
    readonly label?: string;
    readonly contextSize?: (model: string) => number | undefined;
    readonly capabilities?: ProviderCapabilities;
    readonly headers?: Readonly<Record<string, string>>;
    readonly build?: BuildOptions;
    // Last word on the body before it is sent — the ChatGPT backend's allowlist.
    readonly shapeBody?: (body: OpenAIRequestBody, input: ProviderInput) => OpenAIRequestBody;
    // Stream even when the caller asked for a batch response. For a backend
    // that 400s every non-streaming request, the recovery layer's
    // streaming→batch fallback has to become a plain streamed retry.
    readonly alwaysStream?: boolean;
    readonly responseEvents?: (res: Response, input: ProviderInput) => readonly ProviderEvent[];
}

export const createOpenAIProvider = (deps: OpenAIDeps): Provider => {
    const baseUrl = deps.baseUrl ?? DEFAULT_BASE_URL;
    const label = deps.label ?? "OpenAI";

    const requestHeaders: Record<string, string> = {
        ...(deps.apiKey ? { Authorization: `Bearer ${deps.apiKey}` } : {}),
        "Content-Type": "application/json",
        ...deps.headers,
    };

    return {
        id: deps.id ?? "openai",
        capabilities: deps.capabilities ?? OPENAI_CAPABILITIES,

        async *stream(input: ProviderInput): AsyncIterable<ProviderEvent> {
            const streaming = deps.alwaysStream === true || input.stream !== false;
            const built = buildRequestBody(input, deps.build);
            built.stream = streaming;
            const body = deps.shapeBody ? deps.shapeBody(built, input) : built;
            let res: Response;
            try {
                res = await fetch(`${baseUrl}/responses`, {
                    method: "POST",
                    headers: requestHeaders,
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
                let msg = `${label} ${res.status}`;
                try {
                    const json = JSON.parse(text);
                    if (json.error?.message) msg = `${msg}: ${json.error.message}`;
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

            if (deps.responseEvents) yield* deps.responseEvents(res, input);

            try {
                if (!streaming) {
                    yield* parseBatch(res);
                } else {
                    yield* parseStream(res);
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
            return (
                (deps.contextSize ?? ((m: string) => OPENAI_CONTEXT_SIZES[m]))(model) ??
                FALLBACK_CONTEXT_WINDOW
            );
        },
    };
};

export class MissingOpenAIKeyError extends Error {
    constructor(envVar: string) {
        super(`Missing OpenAI API key. Set ${envVar} in your environment.`);
        this.name = "MissingOpenAIKeyError";
    }
}

export const buildOpenAIFromConfig = (config: Config): Provider => {
    const provCfg = config.providers["openai"];
    if (!provCfg) {
        throw new Error("openai provider missing from config.providers");
    }
    const apiKey = resolveApiKey(provCfg);
    if (!apiKey) {
        throw new MissingOpenAIKeyError(provCfg.apiKeyEnv);
    }
    return createOpenAIProvider({ apiKey, baseUrl: provCfg.baseUrl });
};
