import { describe, expect, test } from "bun:test";
import type { Event } from "../pipeline/events.ts";
import { TranscriptBuilder, TranscriptStore } from "./transcriptBuilder.ts";

const LIMITS = { maxRetries: 3, rateLimitMaxRetries: 10 };

const build = () => {
    const store = new TranscriptStore();
    const builder = new TranscriptBuilder(store, LIMITS);
    const feed = (...events: Event[]): void => {
        for (const evt of events) builder.handle(evt);
    };
    return { store, builder, feed };
};

const toolCall = (id: string, name: string, args: unknown): Event => ({
    type: "model.toolCall",
    id,
    name,
    args,
});

describe("TranscriptBuilder", () => {
    test("a cancelled turn drops a call still being written and stops one never run", () => {
        const { store, feed } = build();
        feed(
            toolCall("t1", "Read", { path: "a.ts" }),
            { type: "tool.end", id: "t1", name: "Read", result: { ok: true, value: "x" } } as Event,
            toolCall("t2", "Bash", { command: "ls" }),
            { type: "model.toolCall.starting", id: "t3", name: "Edit" } as Event,
            { type: "turn.end", stopReason: "user_cancel" } as Event,
        );
        expect(store.get().items).toMatchObject([
            { kind: "toolCall", entry: { id: "t1", status: "done" } },
            {
                kind: "toolCall",
                entry: { id: "t2", status: "error", result: { ok: false, error: "stopped" } },
            },
        ]);
    });

    test("stopOpenCalls leaves finished calls and earlier chains alone", () => {
        const first = build();
        first.feed(toolCall("t1", "Bash", { command: "ls" }));
        const second = new TranscriptBuilder(first.store, LIMITS);
        second.stopOpenCalls();
        expect(first.store.get().items).toMatchObject([
            { kind: "toolCall", entry: { id: "t1", status: "running" } },
        ]);
        first.builder.stopOpenCalls();
        expect(first.store.get().items).toMatchObject([
            { kind: "toolCall", entry: { id: "t1", status: "error" } },
        ]);
    });

    test("text is committed at turn.end, not while streaming", () => {
        const { store, feed } = build();
        feed({ type: "turn.start", turnIndex: 0 }, { type: "model.text", delta: "hello" });
        expect(store.get().items).toEqual([]);
        feed({ type: "turn.end", stopReason: "end_turn" } as Event);
        expect(store.get().items).toMatchObject([
            { kind: "message", role: "assistant", content: "hello" },
        ]);
        expect(store.get().streamingText).toBe("");
    });

    test("finished paragraphs become items while the rest is still streaming", () => {
        const { store, feed } = build();
        feed({ type: "model.text", delta: "first paragraph\n\nsecond" });
        expect(store.get().items).toMatchObject([{ kind: "message", content: "first paragraph" }]);
        feed({ type: "turn.end", stopReason: "end_turn" } as Event);
        expect(store.get().items[1]).toMatchObject({ content: "second" });
    });

    test("lastReply holds every paragraph of the final text block", () => {
        const { builder, feed } = build();
        feed(
            { type: "model.text", delta: "Before the call." },
            toolCall("t1", "Read", { path: "a.ts" }),
            { type: "model.text", delta: "One.\n\nTwo." },
            { type: "model.text", delta: "\n\nThree." },
            { type: "turn.end", stopReason: "end_turn" } as Event,
        );
        expect(builder.lastReply).toBe("One.\n\nTwo.\n\nThree.");
    });

    test("a tool call ends the text block and its result updates the same row", () => {
        const { store, feed } = build();
        feed(
            { type: "model.text", delta: "Let me read it." },
            toolCall("t1", "Read", { path: "a.ts" }),
            {
                type: "tool.end",
                id: "t1",
                name: "Read",
                result: { ok: true, value: "x" },
            } as Event,
        );
        const items = store.get().items;
        expect(items).toHaveLength(2);
        expect(items[0]).toMatchObject({ kind: "message", content: "Let me read it." });
        expect(items[1]).toMatchObject({
            kind: "toolCall",
            entry: { id: "t1", status: "done", args: { path: "a.ts" } },
        });
    });

    test("reasoning is one live think that finishes when text starts", () => {
        const { store, feed } = build();
        feed(
            { type: "model.reasoning", delta: "hmm" },
            { type: "model.reasoning", delta: " ok" },
            { type: "model.text", delta: "done" },
        );
        const think = store.get().items.filter((i) => i.kind === "thinking");
        expect(think).toHaveLength(1);
        expect(think[0]).toMatchObject({ status: "done", content: "hmm ok" });
    });

    test("a repeated retry gets one line, then one count at turn.end", () => {
        const { store, feed } = build();
        const retry = (attempt: number): Event => ({
            type: "recovery.retry",
            kind: "overloaded",
            attempt,
            action: "backoff",
        });
        feed({ type: "turn.start", turnIndex: 0 }, retry(1), retry(2), retry(3));
        expect(store.get().items).toHaveLength(1);
        feed({ type: "turn.end", stopReason: "end_turn" } as Event);
        const lines = store.get().items.map((i) => (i.kind === "system" ? i.content : ""));
        expect(lines[1]).toContain("retried 3 times");
    });

    test("the store notifies subscribers and hands out a new snapshot per change", () => {
        const { store, builder } = build();
        let calls = 0;
        const unsubscribe = store.subscribe(() => {
            calls += 1;
        });
        const before = store.get();
        builder.addSystem("note");
        expect(calls).toBe(1);
        expect(store.get()).not.toBe(before);
        unsubscribe();
        builder.addSystem("again");
        expect(calls).toBe(1);
    });
});
