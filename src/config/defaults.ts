import type { Config } from "./types.ts";

// Fraction of the context window at which full compaction runs. The cheaper
// shapers start a little below it. Claude Code compacts close to the full
// window; 0.5 here made a session shape itself every few reads.
export const DEFAULT_COMPACT_THRESHOLD = 0.8;

export const DEFAULT_CONFIG: Config = {
    defaultProvider: "openrouter",
    providers: {
        openrouter: {
            baseUrl: "https://openrouter.ai/api/v1",
            apiKeyEnv: "OPENROUTER_API_KEY",
        },
        anthropic: {
            baseUrl: "https://api.anthropic.com",
            apiKeyEnv: "ANTHROPIC_API_KEY",
        },
        openai: {
            baseUrl: "https://api.openai.com/v1",
            apiKeyEnv: "OPENAI_API_KEY",
        },
        deepseek: {
            baseUrl: "https://api.deepseek.com",
            apiKeyEnv: "DEEPSEEK_API_KEY",
        },
        ollama: {
            baseUrl: "http://localhost:11434",
            apiKeyEnv: "OLLAMA_API_KEY",
        },
        // llama.cpp's llama-server, local or remote. The key is optional: a
        // server started without --api-key takes none.
        llama: {
            baseUrl: "http://localhost:8080",
            apiKeyEnv: "LLAMA_API_KEY",
        },
        // DARIO_API_KEY is dario's own proxy-auth variable: when the operator
        // sets it on the daemon, the client has to send the same value. It must
        // stay distinct from ANTHROPIC_API_KEY, which belongs to the per-token
        // provider and keeps working independently.
        dario: {
            baseUrl: "http://localhost:3456",
            apiKeyEnv: "DARIO_API_KEY",
        },
        // The same proxy serving a ChatGPT plan. The URL is the proxy's root,
        // like dario's; the provider appends /v1 for the Responses route.
        "dario-openai": {
            baseUrl: "http://localhost:3456",
            apiKeyEnv: "DARIO_API_KEY",
        },
    },
    defaultModel: {
        provider: "openrouter",
        model: "~google/gemini-flash-latest",
        allowFallbacks: true,
        routing: "cheapest",
    },
    compact: {
        threshold: DEFAULT_COMPACT_THRESHOLD,
        defaultMaxTokens: 32_000,
        minReplyTokens: 1024,
    },
    maxTurns: {
        master: 0,
        subagent: 100,
    },
    permissions: {
        defaultMode: "NORMAL",
        rules: [],
        heuristicGating: true,
    },
    webTools: {
        cacheTtlMs: 15 * 60 * 1000,
        maxFetchBytes: 10 * 1024 * 1024,
        maxContentChars: 100_000,
        searchFallback: "duckduckgo",
        browser: "auto",
    },
    recovery: {
        maxRetries: 3,
        backoffBaseMs: 500,
        backoffMaxMs: 8_000,
        rateLimitMaxRetries: 10,
        rateLimitBackoffBaseMs: 1_000,
        rateLimitBackoffMaxMs: 60_000,
    },
    gitStatus: {
        enabled: true,
        maxLines: 30,
    },
};

export const FALLBACK_CONTEXT_WINDOW = 128_000;
