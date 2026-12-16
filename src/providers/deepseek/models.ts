// Native DeepSeek context windows. `deepseek-flash` is the current Flash alias
// (V4.1-Flash-1214 as of 2026-12). `deepseek-v4-flash` was retired as a name
// but is still served by the same model, so configs that pinned it keep
// working and keep their window. The legacy `deepseek-chat` /
// `deepseek-reasoner` aliases stay for old usage logs and configs.
export const DEEPSEEK_CONTEXT_SIZES: Readonly<Record<string, number>> = {
    "deepseek-flash": 1_000_000,
    "deepseek-v4-pro": 1_000_000,
    "deepseek-v4-flash": 1_000_000,
    "deepseek-chat": 1_000_000,
    "deepseek-reasoner": 1_000_000,
};
