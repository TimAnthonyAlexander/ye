import { FALLBACK_CONTEXT_WINDOW } from "../../config/index.ts";
import type { Config } from "../../config/index.ts";
import { createAnthropicProvider } from "../anthropic/index.ts";
import { resolveApiKey } from "../apiKey.ts";
import type { Message, Provider, ProviderEvent, ProviderInput } from "../types.ts";
import { DARIO_CONTEXT_SIZES, darioContextSize } from "./models.ts";
import { DARIO_HEADERS, withPassthroughSystem } from "./passthrough.ts";
import { poolFallbackEvents } from "./poolFallback.ts";
import { rewriteReminders } from "./reminders.ts";

export const DARIO_PROVIDER_ID = "dario";
export const DARIO_BASE_URL = "http://localhost:3456";

// dario-local: read at the proxy's front door for per-consumer attribution in
// /analytics and the --max-concurrent-per-consumer cap. It is not on dario's
// list of Claude Code identity headers, so the passthrough path never forwards
// it upstream — it costs the CC-shaped request nothing.
export const DARIO_CONSUMER_HEADERS: Readonly<Record<string, string>> = {
    "x-dario-consumer": "ye",
};

// dario ignores the client key unless the operator set DARIO_API_KEY on the
// proxy, but the header has to carry something — its own docs use "dario".
const PLACEHOLDER_KEY = "dario";

// Keyless like Ollama: the credential is the subscriber's OAuth token, held by
// the proxy. There is no MissingKeyError to throw and nothing to prompt for.
export const buildDarioFromConfig = (config: Config): Provider => {
    const provCfg = config.providers[DARIO_PROVIDER_ID];
    if (!provCfg) {
        throw new Error("dario provider missing from config.providers");
    }
    const inner = createAnthropicProvider({
        apiKey: resolveApiKey(provCfg) ?? PLACEHOLDER_KEY,
        baseUrl: provCfg.baseUrl,
        id: DARIO_PROVIDER_ID,
        contextSizes: DARIO_CONTEXT_SIZES,
        headers: { ...DARIO_HEADERS, ...DARIO_CONSUMER_HEADERS },
        responseEvents: poolFallbackEvents,
        capabilities: {
            promptCache: true,
            toolUse: true,
            vision: true,
            // The OAuth path has no web_search server tool, so WebSearch falls
            // through to Ye's own Brave/DuckDuckGo engines.
            serverSideWebSearch: false,
        },
    });

    // Two places dario's wire format differs from Anthropic's in a way the
    // shared adapter cannot see. It replaces the whole tool array with Claude
    // Code's unless the request is shaped like a CC one, so two marker system
    // blocks go in front (./passthrough.ts); and outside that path it deletes
    // `<system-reminder>` blocks, which older sessions' history still carries,
    // so they are renamed as a safety net (./reminders.ts). Both run before the
    // adapter builds the body.
    return {
        id: inner.id,
        capabilities: inner.capabilities,
        stream: (input: ProviderInput): AsyncIterable<ProviderEvent> =>
            inner.stream({
                ...input,
                messages: withPassthroughSystem(rewriteReminders(input.messages)),
            }),
        getContextSize: async (model: string) => darioContextSize(model) ?? FALLBACK_CONTEXT_WINDOW,
        ...(inner.countTokens
            ? { countTokens: (messages: readonly Message[]) => inner.countTokens!(messages) }
            : {}),
    };
};
