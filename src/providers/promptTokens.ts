import type { ProviderUsage } from "./types.ts";

// The size of the prompt a call sent, cached or not. OpenRouter counts cache
// writes inside `inputTokens` already; Anthropic reports them beside it.
export const promptTokensOf = (providerId: string, usage: ProviderUsage): number =>
    usage.inputTokens +
    (usage.cacheReadTokens ?? 0) +
    (providerId === "openrouter" ? 0 : (usage.cacheCreationTokens ?? 0));
