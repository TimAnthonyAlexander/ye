import type { Event } from "../pipeline/events.ts";
import { type ChatItem, newChatItemId } from "./chatItems.ts";
import {
    flushNotices,
    formatShaperNotice,
    NO_NOTICES,
    type NoticeState,
    reduceRetryNotice,
    type RetryLimits,
} from "./notices.ts";
import { dropLeadingBlankLines, splitFinished } from "./streamBlocks.ts";
import type { ToolCallEntry } from "./toolCall.tsx";

export interface TranscriptSink {
    readonly updateItems: (update: (prev: ChatItem[]) => ChatItem[]) => void;
    // `continues`: an earlier paragraph of this reply is already an item, so
    // the rest draws without a second bullet.
    readonly setStreamingText: (text: string, continues: boolean) => void;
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
    // The start of the newest text block.
    lastReply = "";

    constructor(
        private readonly sink: TranscriptSink,
        private readonly limits: RetryLimits,
    ) {}

    append(item: ChatItem): void {
        this.sink.updateItems((prev) => [...prev, item]);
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

    handle(evt: Event): void {
        switch (evt.type) {
            case "turn.start":
                this.notices = NO_NOTICES;
                return;
            case "shaper.applied":
                this.addSystem(formatShaperNotice(evt));
                return;
            case "recovery.retry": {
                const step = reduceRetryNotice(this.notices, evt, this.limits);
                this.notices = step.state;
                if (step.line !== null) this.addSystem(step.line);
                if (evt.kind === "refusal" || evt.kind === "output_limit") {
                    // Half-streamed tool calls from a declining or cut-off
                    // reply never run; drop their placeholder rows.
                    this.sink.updateItems((prev) => prev.filter((it) => !isPlaceholderCall(it)));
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
                this.append({
                    kind: "toolCall",
                    entry: { id: evt.id, name: evt.name, args: {}, status: "running" },
                });
                return;
            case "model.toolCall": {
                this.finish();
                const entry: ToolCallEntry = {
                    id: evt.id,
                    name: evt.name,
                    args: evt.args,
                    status: "running",
                };
                this.sink.updateItems((prev) => {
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

    private updateEntry(id: string, update: (entry: ToolCallEntry) => ToolCallEntry): void {
        this.sink.updateItems((prev) =>
            prev.map((item) =>
                item.kind === "toolCall" && item.entry.id === id
                    ? { kind: "toolCall", entry: update(item.entry) }
                    : item,
            ),
        );
    }

    private pushText(content: string, continues: boolean): void {
        if (!continues) this.lastReply = content;
        this.append({
            kind: "message",
            id: newChatItemId(),
            role: "assistant",
            content,
            ...(continues ? { continues: true as const } : {}),
        });
    }

    // Streamed text becomes an item only at the genuine end of a text block —
    // a tool call or turn.end — never on a timer: an assistant message is
    // committed to <Static> the moment it is an item, and <Static> cannot
    // redraw a half-written row.
    private commitText(): void {
        this.cancelTextFlush();
        if (this.text.length === 0 && !this.blockCommitted) return;
        const committed = this.text.replace(/\s+$/, "");
        const continues = this.blockCommitted;
        this.text = "";
        this.blockCommitted = false;
        this.sink.setStreamingText("", false);
        if (committed.length > 0) this.pushText(committed, continues);
    }

    // Paragraphs above the last blank line can no longer change, so they become
    // items as they finish. Held back until the block ends, a long reply grew
    // the live region past the terminal height, and Ink's fallback for that
    // case left a stale copy of it above the real one.
    private commitFinishedParagraphs(): void {
        const { done, rest } = splitFinished(this.text);
        if (done.length === 0) return;
        const continues = this.blockCommitted;
        this.text = rest;
        this.blockCommitted = true;
        this.cancelTextFlush();
        this.sink.setStreamingText(rest, true);
        this.pushText(done, continues);
    }

    private scheduleTextFlush(): void {
        if (this.textTimer !== null) return;
        this.textTimer = setTimeout(() => {
            this.textTimer = null;
            this.sink.setStreamingText(this.text, this.blockCommitted);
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
            this.sink.updateItems((prev) =>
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
        this.sink.updateItems((prev) =>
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
export interface TranscriptSnapshot {
    readonly items: readonly ChatItem[];
    readonly streamingText: string;
    readonly streamingContinues: boolean;
    // A model call is in flight; drives the Thinking spinner the way the main
    // chat's `streaming` does.
    readonly streaming: boolean;
}

export const EMPTY_TRANSCRIPT: TranscriptSnapshot = {
    items: [],
    streamingText: "",
    streamingContinues: false,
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

    readonly updateItems = (update: (prev: ChatItem[]) => ChatItem[]): void => {
        this.set({ items: update([...this.snapshot.items]) });
    };

    readonly setStreamingText = (streamingText: string, streamingContinues: boolean): void => {
        this.set({ streamingText, streamingContinues });
    };

    setStreaming(streaming: boolean): void {
        if (this.snapshot.streaming !== streaming) this.set({ streaming });
    }

    private set(patch: Partial<TranscriptSnapshot>): void {
        this.snapshot = { ...this.snapshot, ...patch };
        for (const listener of this.listeners) listener();
    }
}
