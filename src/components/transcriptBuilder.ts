import type { Event } from "../pipeline/events.ts";
import { type ChatItem, newChatItemId } from "./chatItems.ts";
import {
    flushNotices,
    formatGoalNotice,
    formatShaperNotice,
    NO_NOTICES,
    type NoticeState,
    reduceRetryNotice,
    type RetryLimits,
} from "./notices.ts";
import { dropLeadingBlankLines, splitFinished } from "./streamBlocks.ts";
import type { ToolCallEntry } from "./toolCall.tsx";

// One change to what a transcript shows. Items and the streaming text change
// together when a finished paragraph moves from one to the other, and Ink
// renders in React's legacy mode, where every setState outside a key handler
// commits on its own: applied as two updates, the paragraph was in neither for
// a frame and the transcript jumped down by its height and back.
export interface TranscriptChange {
    readonly items?: (prev: ChatItem[]) => ChatItem[];
    readonly streaming?: string;
}

export interface LiveTranscript {
    readonly items: ChatItem[];
    readonly streamingText: string;
}

export const applyChange = <T extends LiveTranscript>(state: T, change: TranscriptChange): T => ({
    ...state,
    ...(change.items ? { items: change.items(state.items) } : {}),
    ...(change.streaming !== undefined ? { streamingText: change.streaming } : {}),
});

export interface TranscriptSink {
    readonly apply: (change: TranscriptChange) => void;
}

export const formatElapsed = (totalSec: number): string => {
    if (totalSec < 60) return `${totalSec}s`;
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return s === 0 ? `${m}m` : `${m}m ${s}s`;
};

// Coalesce token deltas to one render per frame. Without it every streamed
// token re-rendered the whole tree.
const FLUSH_MS = 16;

type Timer = ReturnType<typeof setTimeout>;

const isPlaceholderCall = (item: ChatItem): boolean =>
    item.kind === "toolCall" &&
    item.entry.status === "running" &&
    typeof item.entry.args === "object" &&
    item.entry.args !== null &&
    Object.keys(item.entry.args).length === 0;

const STOPPED = { ok: false, error: "stopped" } as const;

// Turns a pipeline event stream into chat items. The main chat and every
// subagent transcript are built by this one class, so the two can never draw
// the same work differently.
export class TranscriptBuilder {
    private text = "";
    // True once a paragraph of the current text block is an item.
    private blockCommitted = false;
    private textTimer: Timer | null = null;
    private thinking: { id: string; content: string; startedAt: number } | null = null;
    private thinkingTimer: Timer | null = null;
    private notices: NoticeState = NO_NOTICES;
    // Calls shown as running that have had no tool.end yet.
    private readonly open = new Set<string>();
    // The start of the newest text block.
    lastReply = "";

    constructor(
        private readonly sink: TranscriptSink,
        private readonly limits: RetryLimits,
    ) {}

    append(item: ChatItem): void {
        this.updateItems((prev) => [...prev, item]);
    }

    addSystem(content: string): void {
        this.append({ kind: "system", id: newChatItemId(), content });
    }

    // Ends whatever is still being streamed: the live think collapses and the
    // pending text becomes an item.
    finish(): void {
        this.finalizeThinking();
        this.commitText();
    }

    // A cancelled or failed turn sends no tool.end for its calls, so their rows
    // would spin forever. A call still being written never ran and is dropped;
    // one with its arguments is marked stopped.
    stopOpenCalls(): void {
        if (this.open.size === 0) return;
        const open = new Set(this.open);
        this.open.clear();
        this.updateItems((prev) =>
            prev.flatMap((item): ChatItem[] => {
                if (item.kind !== "toolCall" || !open.has(item.entry.id)) return [item];
                if (isPlaceholderCall(item)) return [];
                return [
                    {
                        kind: "toolCall",
                        entry: { ...item.entry, status: "error", result: STOPPED },
                    },
                ];
            }),
        );
    }

    handle(evt: Event): void {
        switch (evt.type) {
            case "turn.start":
                this.notices = NO_NOTICES;
                return;
            case "shaper.applied":
                this.addSystem(formatShaperNotice(evt));
                return;
            case "goal.update":
                this.finish();
                this.addSystem(formatGoalNotice(evt));
                return;
            case "recovery.retry": {
                const step = reduceRetryNotice(this.notices, evt, this.limits);
                this.notices = step.state;
                if (step.line !== null) this.addSystem(step.line);
                if (evt.kind === "refusal" || evt.kind === "output_limit") {
                    // Half-streamed tool calls from a declining or cut-off
                    // reply never run; drop their placeholder rows.
                    this.updateItems((prev) =>
                        prev.filter((it) => {
                            if (!isPlaceholderCall(it)) return true;
                            if (it.kind === "toolCall") this.open.delete(it.entry.id);
                            return false;
                        }),
                    );
                }
                return;
            }
            case "model.reasoning": {
                if (!this.thinking) {
                    const id = newChatItemId();
                    const startedAt = Date.now();
                    this.thinking = { id, content: "", startedAt };
                    this.append({ kind: "thinking", id, content: "", status: "live", startedAt });
                }
                this.thinking.content += evt.delta;
                this.scheduleThinkingFlush();
                return;
            }
            case "model.text":
                this.finalizeThinking();
                this.text += evt.delta;
                if (this.blockCommitted) this.text = dropLeadingBlankLines(this.text);
                if (evt.delta.includes("\n")) this.commitFinishedParagraphs();
                this.scheduleTextFlush();
                return;
            case "model.toolCall.starting":
                this.finish();
                this.open.add(evt.id);
                this.append({
                    kind: "toolCall",
                    entry: { id: evt.id, name: evt.name, args: {}, status: "running" },
                });
                return;
            case "model.toolCall": {
                this.finish();
                this.open.add(evt.id);
                const entry: ToolCallEntry = {
                    id: evt.id,
                    name: evt.name,
                    args: evt.args,
                    status: "running",
                };
                this.updateItems((prev) => {
                    const at = prev.findIndex(
                        (item) => item.kind === "toolCall" && item.entry.id === evt.id,
                    );
                    if (at < 0) return [...prev, { kind: "toolCall", entry }];
                    const copy = [...prev];
                    copy[at] = { kind: "toolCall", entry };
                    return copy;
                });
                return;
            }
            case "tool.end":
                this.open.delete(evt.id);
                this.updateEntry(evt.id, (entry) => ({
                    ...entry,
                    status: evt.result.ok ? "done" : "error",
                    result: evt.result,
                    ...(evt.refusal !== undefined ? { refusal: evt.refusal } : {}),
                }));
                return;
            case "tool.progress":
                this.updateEntry(evt.id, (entry) => ({ ...entry, progress: evt.lines }));
                return;
            case "permission.prompt":
                this.updateEntry(evt.payload.toolCall.id, (entry) => ({
                    ...entry,
                    prompted: true,
                }));
                return;
            case "turn.end": {
                this.finish();
                if (evt.stopReason === "user_cancel" || evt.stopReason === "error") {
                    this.stopOpenCalls();
                }
                const summary = flushNotices(this.notices);
                this.notices = NO_NOTICES;
                if (summary.length > 0) this.addSystem(summary.join("\n"));
                if (evt.message) this.addSystem(evt.message);
                return;
            }
            default:
                return;
        }
    }

    private updateItems(items: (prev: ChatItem[]) => ChatItem[]): void {
        this.sink.apply({ items });
    }

    private updateEntry(id: string, update: (entry: ToolCallEntry) => ToolCallEntry): void {
        this.updateItems((prev) =>
            prev.map((item) =>
                item.kind === "toolCall" && item.entry.id === id
                    ? { kind: "toolCall", entry: update(item.entry) }
                    : item,
            ),
        );
    }

    // The streaming text set to `text`, and `done` (if any) appended as a reply
    // item, in one change: see TranscriptChange.
    private moveText(done: string, continues: boolean, text: string): void {
        if (done.length > 0) this.lastReply = continues ? `${this.lastReply}\n\n${done}` : done;
        const item: ChatItem = {
            kind: "message",
            id: newChatItemId(),
            role: "assistant",
            content: done,
        };
        this.sink.apply({
            ...(done.length > 0 ? { items: (prev: ChatItem[]) => [...prev, item] } : {}),
            streaming: text,
        });
    }

    // Streamed text becomes an item only at the genuine end of a text block — a
    // tool call or turn.end — or a finished paragraph at a time below, never on
    // a timer, which would cut a reply mid-sentence into two items.
    private commitText(): void {
        this.cancelTextFlush();
        if (this.text.length === 0 && !this.blockCommitted) return;
        const committed = this.text.replace(/\s+$/, "");
        const continues = this.blockCommitted;
        this.text = "";
        this.blockCommitted = false;
        this.moveText(committed, continues, "");
    }

    // Paragraphs above the last blank line can no longer change, so they become
    // items as they finish: measured once and cached, instead of the whole reply
    // being re-wrapped on every streamed token.
    private commitFinishedParagraphs(): void {
        const { done, rest } = splitFinished(this.text);
        if (done.length === 0) return;
        const continues = this.blockCommitted;
        this.text = rest;
        this.blockCommitted = true;
        this.cancelTextFlush();
        this.moveText(done, continues, rest);
    }

    private scheduleTextFlush(): void {
        if (this.textTimer !== null) return;
        this.textTimer = setTimeout(() => {
            this.textTimer = null;
            this.sink.apply({ streaming: this.text });
        }, FLUSH_MS);
    }

    private cancelTextFlush(): void {
        if (this.textTimer === null) return;
        clearTimeout(this.textTimer);
        this.textTimer = null;
    }

    private scheduleThinkingFlush(): void {
        if (this.thinkingTimer !== null) return;
        this.thinkingTimer = setTimeout(() => {
            this.thinkingTimer = null;
            if (!this.thinking) return;
            const { id, content } = this.thinking;
            this.updateItems((prev) =>
                prev.map((item) =>
                    item.kind === "thinking" && item.id === id ? { ...item, content } : item,
                ),
            );
        }, FLUSH_MS);
    }

    private finalizeThinking(): void {
        if (this.thinkingTimer !== null) {
            clearTimeout(this.thinkingTimer);
            this.thinkingTimer = null;
        }
        if (!this.thinking) return;
        const { id, content, startedAt } = this.thinking;
        const elapsedMs = Date.now() - startedAt;
        this.thinking = null;
        this.updateItems((prev) =>
            prev.map((item) =>
                item.kind === "thinking" && item.id === id
                    ? { ...item, content, status: "done", elapsedMs }
                    : item,
            ),
        );
    }
}

// A transcript nobody renders yet: a subagent's, built while it runs so that
// opening it shows everything from the start. Snapshots are immutable and
// replaced on every change, which is what useSyncExternalStore needs.
export interface TranscriptSnapshot extends LiveTranscript {
    // A model call is in flight; drives the Thinking spinner the way the main
    // chat's `streaming` does.
    readonly streaming: boolean;
}

export const EMPTY_TRANSCRIPT: TranscriptSnapshot = {
    items: [],
    streamingText: "",
    streaming: false,
};

export class TranscriptStore implements TranscriptSink {
    private snapshot: TranscriptSnapshot = EMPTY_TRANSCRIPT;
    private readonly listeners = new Set<() => void>();

    readonly get = (): TranscriptSnapshot => this.snapshot;

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    readonly apply = (change: TranscriptChange): void => {
        this.publish(applyChange(this.snapshot, change));
    };

    setStreaming(streaming: boolean): void {
        if (this.snapshot.streaming !== streaming) this.publish({ ...this.snapshot, streaming });
    }

    private publish(snapshot: TranscriptSnapshot): void {
        this.snapshot = snapshot;
        for (const listener of this.listeners) listener();
    }
}
