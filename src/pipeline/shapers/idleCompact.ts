import { DEFAULT_COMPACT_THRESHOLD, type Config } from "../../config/index.ts";
import type { Provider } from "../../providers/index.ts";
import type { SessionState } from "../state.ts";
import { runManualCompact, type ManualCompactResult } from "./manualCompact.ts";
import { estimateTokens } from "./tokens.ts";

// Claude Code's numbers. The prompt cache outlives a short pause but not an
// hour, so a session left alone that long pays full price to re-send its whole
// prefix on the next prompt. Compacting while idle swaps that for one summary
// call on the cheap model.
export const DEFAULT_IDLE_COMPACT_MINUTES = 54;
export const DEFAULT_IDLE_COMPACT_MIN_TOKENS = 200_000;

export const idleCompactDelayMs = (config: Config): number | null => {
    const minutes = config.compact?.idleMinutes ?? DEFAULT_IDLE_COMPACT_MINUTES;
    return minutes > 0 ? minutes * 60_000 : null;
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

export const shouldIdleCompact = (state: SessionState, config: Config): boolean =>
    idleCompactDelayMs(config) !== null &&
    state.history.length > 0 &&
    estimateTokens(state.history) >= idleCompactFloor(config, state.contextWindow);

export interface IdleCompactInput {
    readonly state: SessionState;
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
    if (!shouldIdleCompact(input.state, input.config)) return null;
    return runManualCompact({ ...input, focus: "" });
};
