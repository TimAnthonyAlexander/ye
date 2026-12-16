import type { ProviderId } from "../config/index.ts";

export interface ModelInfo {
    readonly provider: ProviderId;
    readonly id: string;
    readonly label: string;
}

// Single source of truth for the user-facing model picker. Add new entries here;
// no other file enumerates models. The `id` is the provider-native model name
// passed to the API; `label` is what appears in the picker.
const MODELS: readonly ModelInfo[] = [
    // The first entry per provider is what defaultModelFor picks on a provider
    // switch. OpenRouter's stays the cheap Gemini alias that is also the
    // product default; Opus 5.5 leads anthropic, dario and the OpenRouter
    // Claude group; GPT-6.2 Sol is OpenAI's go-to.
    { provider: "openrouter", id: "~google/gemini-flash-latest", label: "Gemini Flash (latest)" },
    { provider: "openrouter", id: "google/gemini-4-carbon", label: "Gemini 4 Carbon" },
    { provider: "openrouter", id: "google/gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
    { provider: "openrouter", id: "google/gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite" },
    { provider: "openrouter", id: "moonshotai/kimi-k3.1-pro", label: "Kimi K3.1 Pro" },
    { provider: "openrouter", id: "z-ai/glm-5.4", label: "GLM 5.4" },
    { provider: "openrouter", id: "qwen/qwen4-max", label: "Qwen4 Max" },
    {
        provider: "openrouter",
        id: "deepseek/deepseek-v4-pro",
        label: "DeepSeek v4 Pro (OpenRouter)",
    },
    { provider: "openrouter", id: "anthropic/claude-opus-5.5", label: "Opus 5.5 (OpenRouter)" },
    { provider: "openrouter", id: "anthropic/claude-sonnet-5.5", label: "Sonnet 5.5 (OpenRouter)" },
    { provider: "openrouter", id: "anthropic/claude-haiku-5.5", label: "Haiku 5.5 (OpenRouter)" },
    { provider: "openrouter", id: "anthropic/claude-fable-5.2", label: "Fable 5.2 (OpenRouter)" },
    { provider: "openrouter", id: "anthropic/claude-fable-5.1", label: "Fable 5.1 (OpenRouter)" },
    { provider: "openrouter", id: "anthropic/claude-opus-5", label: "Opus 5 (OpenRouter)" },
    { provider: "openrouter", id: "anthropic/claude-sonnet-5", label: "Sonnet 5 (OpenRouter)" },
    { provider: "openrouter", id: "anthropic/claude-fable-5", label: "Fable 5 (OpenRouter)" },
    { provider: "openrouter", id: "anthropic/claude-opus-4.8", label: "Opus 4.8 (OpenRouter)" },
    { provider: "openrouter", id: "anthropic/claude-opus-4.7", label: "Opus 4.7 (OpenRouter)" },
    { provider: "openrouter", id: "anthropic/claude-sonnet-4.6", label: "Sonnet 4.6 (OpenRouter)" },
    { provider: "openrouter", id: "anthropic/claude-haiku-4.5", label: "Haiku 4.5 (OpenRouter)" },
    {
        provider: "openrouter",
        id: "google/gemini-3.1-pro-preview",
        label: "Gemini 3.1 Pro Preview",
    },
    { provider: "openrouter", id: "google/gemini-2.5-flash-lite", label: "Gemini 2.5 Flash Lite" },
    { provider: "deepseek", id: "deepseek-v4-pro", label: "DeepSeek V4 Pro" },
    { provider: "deepseek", id: "deepseek-flash", label: "DeepSeek Flash" },
    { provider: "anthropic", id: "claude-opus-5-5", label: "Opus 5.5" },
    { provider: "anthropic", id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
    { provider: "anthropic", id: "claude-haiku-5-5", label: "Haiku 5.5" },
    { provider: "anthropic", id: "claude-fable-5-2", label: "Fable 5.2" },
    { provider: "anthropic", id: "claude-fable-5-1", label: "Fable 5.1" },
    { provider: "anthropic", id: "claude-opus-5", label: "Opus 5" },
    { provider: "anthropic", id: "claude-sonnet-5", label: "Sonnet 5" },
    { provider: "anthropic", id: "claude-fable-5", label: "Fable 5" },
    { provider: "anthropic", id: "claude-opus-4-8", label: "Opus 4.8" },
    { provider: "anthropic", id: "claude-opus-4-7", label: "Opus 4.7" },
    { provider: "anthropic", id: "claude-sonnet-4-6", label: "Sonnet 4.6" },
    { provider: "anthropic", id: "claude-haiku-4-5", label: "Haiku 4.5" },
    // Subscription models via the local dario proxy, in the same order as the
    // anthropic provider. `[1m]` is dario's long-context label, not an upstream
    // model id, and dario offers no 1M haiku.
    { provider: "dario", id: "claude-opus-5-5", label: "Opus 5.5 (Subscription)" },
    { provider: "dario", id: "claude-opus-5-5[1m]", label: "Opus 5.5 · 1M (Subscription)" },
    { provider: "dario", id: "claude-sonnet-5-5", label: "Sonnet 5.5 (Subscription)" },
    { provider: "dario", id: "claude-sonnet-5-5[1m]", label: "Sonnet 5.5 · 1M (Subscription)" },
    { provider: "dario", id: "claude-haiku-5-5", label: "Haiku 5.5 (Subscription)" },
    { provider: "dario", id: "claude-fable-5-2", label: "Fable 5.2 (Subscription)" },
    { provider: "dario", id: "claude-fable-5-2[1m]", label: "Fable 5.2 · 1M (Subscription)" },
    { provider: "dario", id: "claude-fable-5-1", label: "Fable 5.1 (Subscription)" },
    { provider: "dario", id: "claude-fable-5-1[1m]", label: "Fable 5.1 · 1M (Subscription)" },
    { provider: "dario", id: "claude-opus-5", label: "Opus 5 (Subscription)" },
    { provider: "dario", id: "claude-opus-5[1m]", label: "Opus 5 · 1M (Subscription)" },
    { provider: "dario", id: "claude-sonnet-5", label: "Sonnet 5 (Subscription)" },
    { provider: "dario", id: "claude-sonnet-5[1m]", label: "Sonnet 5 · 1M (Subscription)" },
    { provider: "dario", id: "claude-fable-5", label: "Fable 5 (Subscription)" },
    { provider: "dario", id: "claude-fable-5[1m]", label: "Fable 5 · 1M (Subscription)" },
    { provider: "dario", id: "claude-opus-4-8", label: "Opus 4.8 (Subscription)" },
    { provider: "dario", id: "claude-opus-4-8[1m]", label: "Opus 4.8 · 1M (Subscription)" },
    { provider: "dario", id: "claude-haiku-4-5", label: "Haiku 4.5 (Subscription)" },
    { provider: "openai", id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
    { provider: "openai", id: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
    { provider: "openai", id: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
    { provider: "openai", id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
    { provider: "openai", id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
    { provider: "openai", id: "gpt-6-luna", label: "GPT-6 Luna" },
    { provider: "openai", id: "gpt-5.6-sol", label: "GPT-5.6 Sol" },
    { provider: "openai", id: "gpt-5.6-terra", label: "GPT-5.6 Terra" },
    { provider: "openai", id: "gpt-5.6-luna", label: "GPT-5.6 Luna" },
    { provider: "openai", id: "gpt-5.5-pro", label: "GPT-5.5 Pro" },
    { provider: "openai", id: "gpt-5.5", label: "GPT-5.5" },
    { provider: "openai", id: "gpt-5.4", label: "GPT-5.4" },
    { provider: "openai", id: "gpt-5.4-mini", label: "GPT-5.4 mini" },
    { provider: "openai", id: "gpt-5.2-pro", label: "GPT-5.2 Pro" },
    { provider: "openai", id: "gpt-5.2", label: "GPT-5.2" },
    // Deprecated but still served: gpt-4.1 shuts down 2027-01-14, gpt-5.1 and
    // gpt-5.3-codex 2027-04-01.
    { provider: "openai", id: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
    { provider: "openai", id: "gpt-5.1", label: "GPT-5.1" },
    { provider: "openai", id: "gpt-4.1", label: "GPT-4.1" },
    // A ChatGPT plan lists its own models per account; /model shows what dario
    // discovered on /v1/models and falls back to these when it cannot ask.
    { provider: "dario-openai", id: "gpt-5.6-sol", label: "GPT-5.6 Sol (Subscription)" },
    { provider: "dario-openai", id: "gpt-5.6-terra", label: "GPT-5.6 Terra (Subscription)" },
    { provider: "dario-openai", id: "gpt-5.6-luna", label: "GPT-5.6 Luna (Subscription)" },
    { provider: "dario-openai", id: "gpt-5.5", label: "GPT-5.5 (Subscription)" },
    // Ollama models are user-installed locally — these are placeholders that
    // appear in /model alongside whatever /api/tags reports as actually pulled.
    { provider: "ollama", id: "qwen4:35b-a3b", label: "Qwen4 35B-A3B (Ollama)" },
    { provider: "ollama", id: "qwen3.8:27b", label: "Qwen3.8 27B (Ollama)" },
    { provider: "ollama", id: "gpt-oss:20b", label: "GPT-OSS 20B (Ollama)" },
];

export const listModels = (providerId?: string): readonly ModelInfo[] =>
    providerId ? MODELS.filter((m) => m.provider === providerId) : MODELS;

export const findModel = (id: string): ModelInfo | undefined => MODELS.find((m) => m.id === id);

export const findModelLabel = (id: string): string => findModel(id)?.label ?? id;

// First model registered for a provider. Used as the fallback when switching
// providers via /provider — we pick a sensible default model rather than
// inheriting a model from a different provider.
export const defaultModelFor = (providerId: string): ModelInfo | undefined =>
    MODELS.find((m) => m.provider === providerId);
