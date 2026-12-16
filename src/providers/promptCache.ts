import { needsExplicitCacheBreakpoints } from "./openrouter/cacheControl.ts";

const MINUTE_MS = 60_000;

// Claude's cache charges a write premium and keeps nothing past the first
// changed block, so rewriting old history re-sends all of it at the write rate.
export const isClaudeRoute = (providerId: string, model: string): boolean =>
    providerId === "anthropic" ||
    providerId === "dario" ||
    (providerId === "openrouter" && needsExplicitCacheBreakpoints(model));

// Ye's own breakpoints take Anthropic's 5-minute default. dario drops them on
// its passthrough path and stamps Claude Code's, which last an hour.
export const promptCacheTtlMs = (providerId: string, model: string): number | null => {
    if (providerId === "dario") return 60 * MINUTE_MS;
    if (isClaudeRoute(providerId, model)) return 5 * MINUTE_MS;
    return null;
};
