import type { Message } from "../providers/index.ts";

// A compaction, recorded where it happened: the summary and how many of the
// newest messages stayed as they were. Unrecorded, a resume rebuilt the whole
// history from before it, and a session compacted twice came back at 1.68M
// tokens for a 1M model.
export const COMPACTED_EVENT = "history.compacted";

export const compactedEvent = (
    summary: string,
    kept: number,
): { readonly type: string; readonly summary: string; readonly kept: number } => ({
    type: COMPACTED_EVENT,
    summary,
    kept,
});

export interface RecordedCompaction {
    readonly summary: string;
    readonly kept: number;
}

export const parseCompacted = (evt: Record<string, unknown>): RecordedCompaction | null =>
    typeof evt.summary === "string" &&
    evt.summary.length > 0 &&
    typeof evt.kept === "number" &&
    evt.kept >= 0
        ? { summary: evt.summary, kept: evt.kept }
        : null;

export const summaryMessage = (summary: string): Message => ({
    role: "system",
    content: `Earlier conversation summary:\n${summary}`,
});

const hasToolCalls = (m: Message): boolean =>
    m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length > 0;

// Walk a proposed cut backwards until it no longer separates a tool call from
// its result, which providers reject. 0 when no clean cut exists.
export const findCleanBoundary = (history: readonly Message[], proposed: number): number => {
    let i = Math.max(0, Math.min(proposed, history.length));
    while (i > 0) {
        const head = history[i];
        const tail = history[i - 1];
        if (head?.role !== "tool" && !(tail && hasToolCalls(tail))) break;
        i -= 1;
    }
    return i;
};
