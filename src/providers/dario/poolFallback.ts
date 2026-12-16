import type { ProviderEvent, ProviderInput } from "../types.ts";

// dario answers with another model when every seat that could serve the asked
// one is drained — only when the operator armed `--pool-fallback`, and never
// silently: the substitute is named in this header. The value is a model id,
// or `credits:<model>` for the metered Console-credits rung, and is reported as
// dario wrote it.
export const POOL_FALLBACK_HEADER = "x-dario-pool-fallback";

export const poolFallbackEvents = (
    res: Response,
    input: ProviderInput,
): readonly ProviderEvent[] => {
    const to = res.headers.get(POOL_FALLBACK_HEADER)?.trim();
    if (!to || to === input.model) return [];
    return [{ type: "model.fallback", from: input.model, to, reason: "pool" }];
};
