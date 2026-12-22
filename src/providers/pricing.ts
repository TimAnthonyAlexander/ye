import type { ProviderUsage } from "./types.ts";

// USD per 1M tokens. Fields:
//   input            — fresh, uncached input
//   output           — completion / output
//   cacheRead        — cache-hit input (Anthropic cache_read, OpenAI cached_tokens)
//   cacheWrite       — cache-creation input (Anthropic 5min ephemeral default)
// Absent fields = not applicable / not published. Models absent from these
// tables return null cost — totals skip them rather than guess.
//
// Source of truth: the official Anthropic / OpenAI / DeepSeek pricing pages as
// of 2026-12, with explicit overrides for *-pro and *-codex-* SKUs.
// OpenRouter routes get cost directly from `usage.cost` in the API response;
// we never consult these tables for openrouter.
export interface ModelPricing {
    readonly input: number;
    readonly output: number;
    readonly cacheRead?: number;
    readonly cacheWrite?: number;
}

// Deliberately no `dario` or `dario-openai` table: both bill against a flat-fee
// subscription, so per-token dollars would be fabricated. lookupPricing returns
// undefined for it and callers store null cost rather than zero.
//
// cacheWrite is the 5-minute ephemeral rate, 1.25x input, which is the only TTL
// Ye requests.
//
// Haiku 5.5 is tiered: $0.10 / $0.50 for prompts up to 100K tokens, $0.50 /
// $2.50 beyond. ModelPricing holds one rate per field, so the table carries the
// base tier — the rate every internal call Ye routes there is billed at. A
// main-chain Haiku 5.5 session past 100K tokens is under-reported by 5x.
const ANTHROPIC_PRICING: Readonly<Record<string, ModelPricing>> = {
    "claude-fable-5-2": { input: 8.0, output: 40.0, cacheRead: 0.2, cacheWrite: 10.0 },
    "claude-fable-5-1": { input: 10.0, output: 50.0, cacheRead: 0.25, cacheWrite: 12.5 },
    "claude-fable-5": { input: 10.0, output: 50.0, cacheRead: 1.0, cacheWrite: 12.5 },
    "claude-opus-5-6": { input: 4.0, output: 20.0, cacheRead: 0.2, cacheWrite: 5.0 },
    "claude-opus-5-5": { input: 4.0, output: 20.0, cacheRead: 0.2, cacheWrite: 5.0 },
    "claude-opus-5": { input: 5.0, output: 25.0, cacheRead: 0.5, cacheWrite: 6.25 },
    "claude-opus-4-8": { input: 5.0, output: 25.0, cacheRead: 0.5, cacheWrite: 6.25 },
    "claude-opus-4-7": { input: 5.0, output: 25.0, cacheRead: 0.5, cacheWrite: 6.25 },
    "claude-opus-4-6": { input: 5.0, output: 25.0, cacheRead: 0.5, cacheWrite: 6.25 },
    "claude-sonnet-5-6": { input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 2.5 },
    "claude-sonnet-5-5": { input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 2.5 },
    "claude-sonnet-5": { input: 2.0, output: 10.0, cacheRead: 0.2, cacheWrite: 2.5 },
    "claude-sonnet-4-6": { input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 3.75 },
    "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    "claude-haiku-4-5": { input: 1.0, output: 5.0, cacheRead: 0.1, cacheWrite: 1.25 },
};

// DeepSeek native (api.deepseek.com). Their chat-completions response carries
// only token counts in `usage`, never a cost figure — every native call has to
// be priced locally. Cache hits are read from `prompt_tokens_details.cached_tokens`.
//
// These are the off-peak rates. DeepSeek charges 2x during peak hours (01–04
// and 06–10 UTC, Monday to Friday), and ModelPricing holds one rate, so a
// peak-hour call is under-reported by half. Off-peak is the floor; picking the
// peak rate would over-report every other hour of the week instead.
//
// `deepseek-v4-flash` is a retired name the API still serves with the current
// Flash model, and the legacy `deepseek-chat` / `deepseek-reasoner` aliases
// route there too, so all three bill at the `deepseek-flash` rate.
const DEEPSEEK_FLASH: ModelPricing = { input: 0.15, output: 0.6, cacheRead: 0.003 };
const DEEPSEEK_PRICING: Readonly<Record<string, ModelPricing>> = {
    "deepseek-flash": DEEPSEEK_FLASH,
    "deepseek-v4-pro": { input: 0.66, output: 1.98, cacheRead: 0.022 },
    "deepseek-v4-flash": DEEPSEEK_FLASH,
    "deepseek-chat": DEEPSEEK_FLASH,
    "deepseek-reasoner": DEEPSEEK_FLASH,
};

// OpenAI reports cache hits but not cache writes, so no cacheWrite rate: from
// gpt-5.6 a 12h implicit cache write costs 2.5x input and that premium is not
// in these totals. Shut-down ids (gpt-5, gpt-5.1-codex-max, gpt-5.2-codex) stay
// so old usage logs still price.
const OPENAI_PRICING: Readonly<Record<string, ModelPricing>> = {
    "gpt-6.3-astra": { input: 8.0, output: 40.0, cacheRead: 0.4 },
    "gpt-6.2-astra": { input: 8.0, output: 40.0, cacheRead: 0.4 },
    "gpt-6.2-sol": { input: 2.0, output: 10.0, cacheRead: 0.1 },
    "gpt-6.1-sol": { input: 2.0, output: 10.0, cacheRead: 0.1 },
    "gpt-6.1-terra": { input: 1.0, output: 5.0, cacheRead: 0.05 },
    "gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01 },
    "gpt-5.6-sol": { input: 5.0, output: 30.0, cacheRead: 0.5 },
    "gpt-5.6-terra": { input: 2.0, output: 12.0, cacheRead: 0.2 },
    "gpt-5.6-luna": { input: 0.2, output: 1.2, cacheRead: 0.02 },
    "gpt-5.5-pro": { input: 30.0, output: 180.0 },
    "gpt-5.5": { input: 5.0, output: 30.0, cacheRead: 0.5 },
    "gpt-5.4": { input: 2.5, output: 15.0, cacheRead: 0.25 },
    "gpt-5.4-mini": { input: 0.75, output: 4.5, cacheRead: 0.075 },
    "gpt-5.3-codex": { input: 1.75, output: 14.0, cacheRead: 0.175 },
    "gpt-5.2-pro": { input: 21.0, output: 168.0 },
    "gpt-5.2-codex": { input: 1.75, output: 14.0, cacheRead: 0.175 },
    "gpt-5.2": { input: 1.75, output: 14.0, cacheRead: 0.175 },
    "gpt-5.1-codex-max": { input: 1.25, output: 10.0, cacheRead: 0.125 },
    "gpt-5.1-codex-mini": { input: 0.25, output: 2.0, cacheRead: 0.025 },
    "gpt-5.1": { input: 1.25, output: 10.0, cacheRead: 0.125 },
    "gpt-5": { input: 1.25, output: 10.0, cacheRead: 0.125 },
    "gpt-5-mini": { input: 0.25, output: 2.0, cacheRead: 0.025 },
    "codex-mini-latest": { input: 1.5, output: 6.0, cacheRead: 0.375 },
    "gpt-4.1": { input: 2.0, output: 8.0, cacheRead: 0.5 },
    "gpt-4.1-mini": { input: 0.4, output: 1.6, cacheRead: 0.1 },
};

export const lookupPricing = (providerId: string, model: string): ModelPricing | undefined => {
    if (providerId === "anthropic") return ANTHROPIC_PRICING[model];
    if (providerId === "openai") return OPENAI_PRICING[model];
    if (providerId === "deepseek") return DEEPSEEK_PRICING[model];
    // openrouter and any unknown provider: cost comes from API directly
    return undefined;
};

// Compute USD cost from a token breakdown. Returns undefined for models we
// don't have rates for — caller stores that as null/omitted, never zero.
export const computeCostUsd = (
    providerId: string,
    model: string,
    usage: Pick<
        ProviderUsage,
        "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheCreationTokens"
    >,
): number | undefined => {
    const p = lookupPricing(providerId, model);
    if (!p) return undefined;
    const inUsd = (usage.inputTokens * p.input) / 1_000_000;
    const outUsd = (usage.outputTokens * p.output) / 1_000_000;
    const cacheReadUsd =
        usage.cacheReadTokens && p.cacheRead !== undefined
            ? (usage.cacheReadTokens * p.cacheRead) / 1_000_000
            : 0;
    const cacheWriteUsd =
        usage.cacheCreationTokens && p.cacheWrite !== undefined
            ? (usage.cacheCreationTokens * p.cacheWrite) / 1_000_000
            : 0;
    return inUsd + outUsd + cacheReadUsd + cacheWriteUsd;
};

// What a subscription call would have cost on the metered API it stands in
// for: dario's Claude ids are the Anthropic API's plus a client-side `[1m]`
// label, and its ChatGPT ids are OpenAI's behind a `codex:` / `chatgpt:`
// namespace. An estimate for display only, never written to usage.jsonl.
export const apiEquivalentCostUsd = (
    providerId: string,
    model: string,
    usage: Pick<
        ProviderUsage,
        "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheCreationTokens"
    >,
): number | undefined => {
    if (providerId === "dario") {
        // dario stamps Claude Code's 1-hour breakpoints, written at 2x input.
        const p = ANTHROPIC_PRICING[model.replace(/\[1m\]$/, "")];
        if (!p) return undefined;
        return (
            (usage.inputTokens * p.input +
                usage.outputTokens * p.output +
                (usage.cacheReadTokens ?? 0) * (p.cacheRead ?? 0) +
                (usage.cacheCreationTokens ?? 0) * p.input * 2) /
            1_000_000
        );
    }
    if (providerId === "dario-openai")
        return computeCostUsd("openai", model.replace(/^(?:codex|chatgpt):/, ""), usage);
    return undefined;
};
