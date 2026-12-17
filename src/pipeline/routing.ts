import type { Config, ProviderSort, ReasoningEffort, RoutingStrategy } from "../config/index.ts";
import type { SessionState } from "./state.ts";

// providerOptions object built per turn. The routing fields are OpenRouter's;
// `effort` is read by the Anthropic (and dario) and OpenAI adapters. Shape is the open
// `Readonly<Record<string, unknown>>` recovery.ts expects, with typed alias
// names below for documentation.
export type ResolvedProviderOptions = Readonly<{
    readonly providerOrder?: readonly string[];
    readonly allowFallbacks?: boolean;
    readonly providerSort?: ProviderSort;
    readonly effort?: ReasoningEffort;
}> &
    Readonly<Record<string, unknown>>;

const EFFORT_ORDER: readonly ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];

// The higher of two levels. An unset base is the provider's own default, which
// a raise always replaces.
export const raiseEffort = (
    base: ReasoningEffort | undefined,
    raise: ReasoningEffort | undefined,
): ReasoningEffort | undefined => {
    if (raise === undefined) return base;
    if (base === undefined) return raise;
    return EFFORT_ORDER.indexOf(raise) > EFFORT_ORDER.indexOf(base) ? raise : base;
};

// A custom agent's own level → the session's level (`/effort max`) or the saved
// default, raised by `ultrathink` for the chain it started.
export const resolveEffort = (config: Config, state: SessionState): ReasoningEffort | undefined =>
    state.effortOverride ??
    raiseEffort(state.sessionEffort ?? config.defaultModel.effort, state.promptEffort);

const ROUTING_TO_SORT: Record<Exclude<RoutingStrategy, "sticky">, ProviderSort> = {
    cheapest: "price",
    fastest: "throughput",
    latency: "latency",
};

// Resolve per-turn provider routing based on (in order of precedence):
//
//   1. Explicit `defaultModel.providerOrder` (advanced override, untouched)
//   2. Explicit `defaultModel.providerSort` (legacy override, kept for users
//      who set it directly before the routing field existed)
//   3. `defaultModel.routing` (user-facing /routing strategy)
//      - cheapest → price
//      - fastest  → throughput
//      - latency  → latency
//      - sticky   → providerOrder pinned to the upstream captured from the
//                   first usage event in this session for `activeModel`;
//                   falls back to "price" until a pin is captured
//   4. Default: cheapest / "price"
export const resolveProviderOptions = (
    config: Config,
    state: SessionState,
    activeModel: string,
): ResolvedProviderOptions => {
    const dm = config.defaultModel;
    const allow = dm.allowFallbacks;
    const effort = resolveEffort(config, state);
    const withAllow = (out: ResolvedProviderOptions): ResolvedProviderOptions => ({
        ...out,
        ...(allow !== undefined ? { allowFallbacks: allow } : {}),
        ...(effort !== undefined ? { effort } : {}),
    });

    if (dm.providerOrder && dm.providerOrder.length > 0) {
        return withAllow({ providerOrder: dm.providerOrder });
    }
    if (dm.providerSort) {
        return withAllow({ providerSort: dm.providerSort });
    }

    const routing: RoutingStrategy = dm.routing ?? "cheapest";

    if (routing === "sticky") {
        const pinned = state.pinnedUpstream?.[activeModel];
        if (pinned) {
            return withAllow({ providerOrder: [pinned] });
        }
        return withAllow({ providerSort: "price" });
    }

    return withAllow({ providerSort: ROUTING_TO_SORT[routing] });
};

// Called after each model usage event. Captures the upstream provider for
// the active model on the first turn it appears, so subsequent turns can pin
// to the same upstream when routing strategy is "sticky".
export const capturePinnedUpstream = (
    state: SessionState,
    config: Config,
    activeModel: string,
    upstream: string,
): void => {
    if (config.defaultModel.routing !== "sticky") return;
    const current = state.pinnedUpstream ?? {};
    if (current[activeModel]) return;
    state.pinnedUpstream = { ...current, [activeModel]: upstream };
};

// Cleared on /model and /provider switches — pins are model-specific (you
// don't want yesterday's V4 Pro pin applied to today's Claude session).
export const clearPinnedUpstreams = (state: SessionState): void => {
    state.pinnedUpstream = undefined;
};
