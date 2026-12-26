import {
    type Message,
    type Provider,
    type ProviderError,
    resolveInternalCall,
} from "../../providers/index.ts";
import type { Config } from "../../config/index.ts";
import { appendUsageRecord } from "../../storage/index.ts";
import { compactedEvent, findCleanBoundary, summaryMessage } from "../../storage/compaction.ts";
import { estimateMessageTokens, estimateTokens, tokenScale } from "./tokens.ts";
import type { ShaperContext, ShaperResult } from "./types.ts";

export type SummaryPromptStyle = "auto-compact" | "collapse";

export interface SummarizeOptions {
    readonly preserveRecent: number;
    readonly promptStyle: SummaryPromptStyle;
    // Manual /compact steer. Appended to the summarizer prompt so the user can
    // bias what survives compaction.
    readonly focus?: string;
    // Cancels the summary call. An aborted run replaces nothing: history may
    // have moved on while the summary was being written.
    readonly signal?: AbortSignal;
}

export interface SummarizeOutcome {
    readonly result: ShaperResult;
    readonly freedTokens: number;
    // Why the summary call failed, on a "skip" that is a failure.
    readonly error?: string;
}

const PROMPT_AUTO_COMPACT =
    "Summarize the conversation above in <=300 words. Preserve names of files, " +
    "functions, and decisions made. The summary will replace the older messages.";

const PROMPT_COLLAPSE =
    "Summarize the older conversation above in <=200 words. Preserve names of " +
    "files, functions, and decisions made. The recent conversation is preserved " +
    "verbatim and follows; this summary replaces only the older portion.";

const promptFor = (style: SummaryPromptStyle, focus: string | undefined): string => {
    const base = style === "collapse" ? PROMPT_COLLAPSE : PROMPT_AUTO_COMPACT;
    if (!focus || focus.trim().length === 0) return base;
    return `${base} Keep everything relevant to this in full detail: ${focus.trim()}`;
};

class SummaryError extends Error {
    constructor(readonly error: ProviderError) {
        super(error.message);
        this.name = "SummaryError";
    }
}

interface SummaryCall {
    readonly provider: Provider;
    readonly config: Config;
    readonly prompt: string;
    readonly sessionId: string;
    readonly projectId: string;
    readonly signal: AbortSignal | undefined;
}

const summarize = async (call: SummaryCall, toCompact: readonly Message[]): Promise<string> => {
    const { provider, config, sessionId, projectId, signal } = call;
    let summary = "";
    const target = resolveInternalCall({
        config,
        kind: "summarize",
        activeProvider: provider,
        activeModel: config.defaultModel.model,
        activeProviderOptions: {
            providerOrder: config.defaultModel.providerOrder,
            allowFallbacks: config.defaultModel.allowFallbacks,
            providerSort: config.defaultModel.providerSort,
        },
    });
    for await (const evt of target.provider.stream({
        model: target.model,
        messages: [...toCompact, { role: "user", content: call.prompt }],
        providerOptions: target.providerOptions,
        ...(signal ? { signal } : {}),
    })) {
        if (evt.type === "text.delta") summary += evt.text;
        if (evt.type === "usage") {
            try {
                await appendUsageRecord({
                    sessionId,
                    projectId,
                    provider: target.provider.id,
                    model: target.model,
                    inputTokens: evt.usage.inputTokens,
                    outputTokens: evt.usage.outputTokens,
                    ...(evt.usage.cacheReadTokens !== undefined
                        ? { cacheReadTokens: evt.usage.cacheReadTokens }
                        : {}),
                    ...(evt.usage.cacheCreationTokens !== undefined
                        ? { cacheCreationTokens: evt.usage.cacheCreationTokens }
                        : {}),
                    ...(evt.usage.costUsd !== undefined ? { costUsd: evt.usage.costUsd } : {}),
                    callKind: "summarize",
                });
            } catch {
                // best-effort
            }
        }
        if (evt.type === "stop") {
            if (evt.reason === "error" && evt.error) throw new SummaryError(evt.error);
            break;
        }
    }
    return summary.trim();
};

// The index that puts about half the tokens on either side without separating a
// tool call from its result, or 0 when there is none.
const halfway = (messages: readonly Message[]): number => {
    const sizes = messages.map(estimateMessageTokens);
    const half = sizes.reduce((n, s) => n + s, 0) / 2;
    let seen = 0;
    const middle = sizes.findIndex((s) => (seen += s) >= half);
    return findCleanBoundary(messages, Math.max(1, middle));
};

// History can be larger than the model that has to summarize it. Then it is
// summarized in halves, each split again for as long as it is still too long.
const summarizeInParts = async (
    call: SummaryCall,
    messages: readonly Message[],
): Promise<string> => {
    try {
        return await summarize(call, messages);
    } catch (e) {
        if (!(e instanceof SummaryError) || e.error.kind !== "prompt_too_long") throw e;
        const cut = halfway(messages);
        if (cut === 0 || cut >= messages.length) throw e;
        const older = await summarizeInParts(call, messages.slice(0, cut));
        if (call.signal?.aborted === true) return "";
        const newer = await summarizeInParts(call, messages.slice(cut));
        // Half a summary would silently lose the other half.
        return older.length > 0 && newer.length > 0 ? `${older}\n\n${newer}` : "";
    }
};

// Slice older history at a clean boundary, summarize it via a model call, and
// replace state.history with [summarySystemMessage, ...recent]. Used by both
// autoCompact and contextCollapse — they differ only in tunables.
export const runSummarizeAndReplace = async (
    ctx: ShaperContext,
    opts: SummarizeOptions,
): Promise<SummarizeOutcome> => {
    const { state, session, provider, config } = ctx;

    if (state.history.length <= opts.preserveRecent) {
        return { result: "skip", freedTokens: 0 };
    }

    const boundary = findCleanBoundary(state.history, state.history.length - opts.preserveRecent);
    if (boundary <= 0) {
        return { result: "skip", freedTokens: 0 };
    }

    const olderHistory = state.history.slice(0, boundary);
    const recentHistory = state.history.slice(boundary);

    let summary: string;
    try {
        summary = await summarizeInParts(
            {
                provider,
                config,
                prompt: promptFor(opts.promptStyle, opts.focus),
                sessionId: state.sessionId,
                projectId: state.projectId,
                signal: opts.signal,
            },
            olderHistory,
        );
    } catch (e) {
        if (!(e instanceof SummaryError)) throw e;
        return { result: "skip", freedTokens: 0, error: e.message };
    }
    if (summary.length === 0 || opts.signal?.aborted === true) {
        return { result: "skip", freedTokens: 0 };
    }

    const replacement = summaryMessage(summary);
    const freed = estimateTokens(olderHistory) - estimateTokens([replacement]);

    state.history = [replacement, ...recentHistory];
    // The status shown earlier may have been summarised away; show it again.
    state.lastGitStatusHash = undefined;
    await session.appendEvent(compactedEvent(summary, recentHistory.length));
    return {
        result: "applied",
        freedTokens: Math.max(0, Math.round(freed * tokenScale(state))),
    };
};
