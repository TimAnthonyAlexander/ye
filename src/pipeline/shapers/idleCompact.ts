import { DEFAULT_COMPACT_THRESHOLD, type Config } from "../../config/index.ts";
import type { Provider } from "../../providers/index.ts";
import { promptCacheTtlMs } from "../../providers/promptCache.ts";
import type { SessionState } from "../state.ts";
import { runManualCompact, type ManualCompactResult } from "./manualCompact.ts";
import { historyTokens } from "./tokens.ts";
import type { SessionLog } from "./types.ts";

// Once the prompt cache has expired, the next prompt re-sends the whole prefix
// at full price, so that is when one summary call on the cheap model pays.
// Before it, compacting would break a cache that still works. On Claude the
// delay is the cache lifetime itself; elsewhere it is Claude Code's 54 minutes.
export const DEFAULT_IDLE_COMPACT_MINUTES = 54;
export const DEFAULT_IDLE_COMPACT_MIN_TOKENS = 200_000;

export const idleCompactDelayMs = (
    config: Config,
    providerId: string,
    model: string,
): number | null => {
    const configured = config.compact?.idleMinutes;
    if (configured !== undefined) return configured > 0 ? configured * 60_000 : null;
    return promptCacheTtlMs(providerId, model) ?? DEFAULT_IDLE_COMPACT_MINUTES * 60_000;
};

// Never above the compaction trigger: a context the shapers would already
// compact on the next turn is worth compacting now, on a 128K model as much as
// on a 1M one.
export const idleCompactFloor = (config: Config, contextWindow: number): number => {
    const trigger = Math.floor(
        contextWindow * (config.compact?.threshold ?? DEFAULT_COMPACT_THRESHOLD),
    );
    return Math.min(config.compact?.idleMinTokens ?? DEFAULT_IDLE_COMPACT_MIN_TOKENS, trigger);
};

export const shouldIdleCompact = (
    state: SessionState,
    config: Config,
    providerId: string,
    model: string,
): boolean =>
    idleCompactDelayMs(config, providerId, model) !== null &&
    state.history.length > 0 &&
    historyTokens(state) >= idleCompactFloor(config, state.contextWindow);

export interface IdleCompactInput {
    readonly state: SessionState;
    readonly session: SessionLog;
    readonly provider: Provider;
    readonly config: Config;
    readonly model: string;
    readonly signal: AbortSignal;
}

// null when the session is below the floor. The signal is the cancel path: a
// keystroke or a background wakeup aborts it, and an aborted run leaves history
// untouched.
export const runIdleCompact = async (
    input: IdleCompactInput,
): Promise<ManualCompactResult | null> => {
    if (!shouldIdleCompact(input.state, input.config, input.provider.id, input.model)) return null;
    return runManualCompact({ ...input, focus: "" });
};
