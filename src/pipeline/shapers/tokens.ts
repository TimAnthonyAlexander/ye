import { messageImageTokens } from "../../images/messages.ts";
import type { Message } from "../../providers/index.ts";
import type { SessionState } from "../state.ts";

// Cheap guess: ~4 chars per token on the JSON-serialized message list, plus a
// per-tile count for each image, whose stored path is all the JSON holds. Real
// tokenizers differ from it a lot (Claude 5.x counts about 1.5x as many), so
// anything compared with the context window goes through the meter below.
export const estimateTokens = (messages: readonly Message[]): number =>
    Math.ceil(JSON.stringify(messages).length / 4) +
    messages.reduce((n, m) => n + messageImageTokens(m), 0);

export const estimateMessageTokens = (m: Message): number =>
    Math.ceil(JSON.stringify(m).length / 4) + messageImageTokens(m);

// What the guess is off by, measured on the last request.
export interface TokenMeter {
    // Real tokens per guessed token.
    readonly scale: number;
    // The guess for what a request carries besides history: system prompt and
    // tools. 0 until this process has sent one.
    readonly overhead: number;
}

type Metered = Pick<SessionState, "history" | "tokenMeter">;

// Never below the plain guess, which would compact later than an unmeasured
// session does, and never so high that one odd usage report compacts a small one.
const MAX_SCALE = 3;
const clampScale = (scale: number): number => Math.min(MAX_SCALE, Math.max(1, scale));

export const tokenScale = (state: Pick<SessionState, "tokenMeter">): number =>
    state.tokenMeter?.scale ?? 1;

export const historyTokens = (state: Metered): number =>
    Math.ceil(estimateTokens(state.history) * tokenScale(state));

// The size of the next request.
export const requestTokens = (state: Metered): number =>
    Math.ceil(
        (estimateTokens(state.history) + (state.tokenMeter?.overhead ?? 0)) * tokenScale(state),
    );

// Shapers only shrink history. Where the system prompt and tools alone come
// near a small window, a trigger on the total would shape on every turn.
const MIN_HISTORY_SHARE = 0.15;

export const isPast = (state: SessionState, threshold: number): boolean =>
    requestTokens(state) >= threshold * state.contextWindow &&
    historyTokens(state) >= Math.min(threshold, MIN_HISTORY_SHARE) * state.contextWindow;

// A resumed session knows how big its last request was, but not yet its system
// prompt or tools, so for now the whole difference counts as the scale.
export const meterFromReplay = (
    history: readonly Message[],
    promptTokens: number | null,
): TokenMeter | undefined =>
    promptTokens === null || history.length === 0
        ? undefined
        : { scale: Math.max(1, promptTokens / estimateTokens(history)), overhead: 0 };

export const setRequestOverhead = (state: SessionState, overhead: number): void => {
    const history = estimateTokens(state.history);
    const scale =
        state.tokenMeter?.overhead === 0
            ? clampScale((history * state.tokenMeter.scale) / (history + overhead))
            : tokenScale(state);
    state.tokenMeter = { scale, overhead };
};

// Called with history as the request sent it.
export const measureRequest = (state: SessionState, promptTokens: number): void => {
    if (promptTokens <= 0) return;
    const overhead = state.tokenMeter?.overhead ?? 0;
    const guess = estimateTokens(state.history) + overhead;
    state.tokenMeter = { scale: clampScale(promptTokens / guess), overhead };
};
