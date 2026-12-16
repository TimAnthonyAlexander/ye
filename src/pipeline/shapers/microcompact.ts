import type { Message } from "../../providers/index.ts";
import { isClaudeRoute } from "../../providers/promptCache.ts";
import { estimateMessageTokens, estimateTokens } from "./tokens.ts";
import { SNIP_PREFIX } from "./snip.ts";
import { describeToolCall } from "./toolCallLookup.ts";
import type { Shaper, ShaperContext, ShaperResult } from "./types.ts";

const DEFAULT_THRESHOLD = 0.75;
const DEFAULT_HOT_TAIL = 30;
const DEFAULT_MIN_BYTES = 4096;

export const MICROCOMPACT_PREFIX = "[microcompacted:";

const stubFor = (what: string, originalChars: number): string =>
    `${MICROCOMPACT_PREFIX} ${what}, ${originalChars} chars — old result dropped to save context; run it again if you need it]`;

const isAlreadyShaped = (content: string): boolean =>
    content.startsWith(SNIP_PREFIX) || content.startsWith(MICROCOMPACT_PREFIX);

// Truncates every old tool result outside the hot tail whose content exceeds
// minBytes. Broader and shallower than Snip: replaces the body wholesale with
// a small descriptor stub that retains the tool name, call id, and original
// size. Preserves tool_call_id so providers don't reject orphaned tool results.
// No model call.
const run = async (ctx: ShaperContext): Promise<ShaperResult> => {
    const { state, messages, config, budget } = ctx;
    if (state.shapingFlags.microcompact) return "skip";
    // Same cache cost as snip; see there.
    if (isClaudeRoute(ctx.provider.id, ctx.model)) return "skip";

    const threshold = config.compact?.microcompactThreshold ?? DEFAULT_THRESHOLD;
    const hotTail = config.compact?.microcompactHotTail ?? DEFAULT_HOT_TAIL;
    const minBytes = config.compact?.microcompactMinBytes ?? DEFAULT_MIN_BYTES;

    const tokens = estimateTokens(messages);
    if (tokens / state.contextWindow < threshold) return "skip";

    const protectedStart = state.history.length - hotTail;
    if (protectedStart <= 0) return "skip";

    let truncated = 0;
    let freed = 0;

    for (let i = 0; i < protectedStart; i += 1) {
        const m = state.history[i];
        if (!m || m.role !== "tool") continue;
        if (m.tool_call_id === undefined) continue;
        if (typeof m.content !== "string") continue;
        if (m.content.length <= minBytes) continue;
        if (isAlreadyShaped(m.content)) continue;

        const oldSize = estimateMessageTokens(m);
        const stub: Message = {
            role: "tool",
            tool_call_id: m.tool_call_id,
            content: stubFor(describeToolCall(state.history, m.tool_call_id), m.content.length),
        };
        state.history[i] = stub;
        freed += oldSize - estimateMessageTokens(stub);
        truncated += 1;
    }

    if (truncated === 0) return "skip";

    state.shapingFlags.microcompact = true;
    budget.tokensFreedThisTurn += freed;
    return "applied";
};

export const microcompact: Shaper = {
    name: "microcompact",
    run,
};
