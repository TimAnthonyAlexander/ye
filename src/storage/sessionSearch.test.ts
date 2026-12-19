import { describe, expect, test } from "bun:test";
import {
    extractSession,
    parseQuery,
    searchSessions,
    snippet,
    type IndexedSession,
} from "./sessionSearch.ts";

const line = (type: string, fields: Record<string, unknown> = {}): string =>
    JSON.stringify({ ts: "2026-12-19T10:00:00.000Z", type, ...fields });

const jsonl = (...lines: string[]): string => `${lines.join("\n")}\n`;

const session = (
    id: string,
    texts: readonly string[],
    title: string | null = null,
): IndexedSession => ({
    sessionId: id,
    projectId: "p",
    title,
    modifiedAt: 0,
    messages: texts.map((text, i) => ({
        role: i % 2 === 0 ? "user" : "assistant",
        text,
        lower: text.toLowerCase(),
        ts: "",
        calls: [],
    })),
});

describe("extractSession", () => {
    test("joins streamed deltas into one reply and keeps user text", () => {
        const { messages, title } = extractSession(
            jsonl(
                line("session.title", { title: "Fix the parser" }),
                line("user.message", { content: "why does the parser crash?" }),
                line("turn.start"),
                line("model.reasoning", { delta: "secret thoughts" }),
                line("model.text", { delta: "Because the " }),
                line("model.text", { delta: "input is empty." }),
                line("turn.end", { stopReason: "end_turn" }),
            ),
        );
        expect(title).toBe("Fix the parser");
        expect(messages.map((m) => [m.role, m.text])).toEqual([
            ["user", "why does the parser crash?"],
            ["assistant", "Because the input is empty."],
        ]);
    });

    test("tool calls ride on the reply that made them, one line each", () => {
        const { messages } = extractSession(
            jsonl(
                line("user.message", { content: "fix it" }),
                line("turn.start"),
                line("model.text", { delta: "Reading it." }),
                line("model.toolCall", { id: "a", name: "Read", args: { path: "src/parse.ts" } }),
                line("model.toolCall", { id: "b", name: "Bash", args: { command: "bun   test" } }),
                line("tool.start", { id: "a" }),
                line("tool.end", { id: "a", result: { ok: true, value: "x".repeat(1000) } }),
                line("turn.end"),
                line("turn.start"),
                line("model.text", { delta: "Fixed." }),
                line("turn.end"),
            ),
        );
        expect(messages[1]).toMatchObject({
            role: "assistant",
            text: "Reading it.",
            calls: ["Read src/parse.ts", "Bash bun test"],
        });
        expect(messages[2]?.text).toBe("Fixed.");
        expect(messages.some((m) => m.text.includes("xxxx"))).toBe(false);
    });

    test("injected notes are not the user's words, and SessionSearch calls are not indexed", () => {
        const { messages } = extractSession(
            jsonl(
                line("user.message", {
                    content:
                        "rename it\n<system-note>git status clean</system-note>\n<mentioned-files>secret</mentioned-files>",
                }),
                line("turn.start"),
                line("model.toolCall", {
                    id: "s",
                    name: "SessionSearch",
                    args: { query: "rename" },
                }),
                line("tool.start", { id: "s" }),
                line("turn.end"),
            ),
        );
        expect(messages).toHaveLength(1);
        expect(messages[0]?.text).toBe("rename it");
    });

    test("a note-only message, in the current or the oldest form, is not a user message", () => {
        const { messages } = extractSession(
            jsonl(
                line("user.message", {
                    content:
                        '\n\n<system-note from="ye" hidden-from-user="true">\nA background bash task finished.\n</system-note>',
                }),
                line("user.message", {
                    content: "<system-reminder>A monitor stopped.</system-reminder>",
                }),
                line("user.message", { content: "real words" }),
            ),
        );
        expect(messages.map((m) => m.text)).toEqual(["real words"]);
    });

    test("broken lines are skipped", () => {
        const { messages } = extractSession(
            `{"ts":"x","type":"user.message","content":"ok"}\n{"type":"user.message",broken\n`,
        );
        expect(messages.map((m) => m.text)).toEqual(["ok"]);
    });
});

describe("parseQuery", () => {
    test("words lowercased, phrases kept whole, one-letter words and duplicates dropped", () => {
        expect(parseQuery('Fix "Thinking  Blocks" a fix src/app.tsx')).toEqual([
            "thinking blocks",
            "fix",
            "src/app.tsx",
        ]);
    });
});

describe("searchSessions", () => {
    test("a session covering every term beats one repeating a single term", () => {
        const repeat = session("repeat", ["cache cache cache", "cache again", "more cache"]);
        const cover = session("cover", ["the idle cache", "compaction runs"]);
        const filler = Array.from({ length: 20 }, (_, i) => session(`f${i}`, ["nothing here"]));
        const ranked = searchSessions([repeat, cover, ...filler], ["idle", "cache", "compaction"]);
        expect(ranked.map((r) => r.session.sessionId)).toEqual(["cover", "repeat"]);
    });

    test("a title match alone finds a session", () => {
        const ranked = searchSessions([session("t", ["hello"], "Voice wake phrase")], ["wake"]);
        expect(ranked).toHaveLength(1);
        expect(ranked[0]!.hits).toHaveLength(0);
    });

    test("a word in a tool call counts less than the same word in prose", () => {
        const prose = session("prose", ["we changed the replay logic"]);
        const call: IndexedSession = {
            ...session("call", ["reading"]),
            messages: [
                { role: "assistant", text: "", lower: "", ts: "", calls: ["Read src/replay.ts"] },
            ],
        };
        const ranked = searchSessions([call, prose], ["replay"]);
        expect(ranked.map((r) => r.session.sessionId)).toEqual(["prose", "call"]);
    });
});

describe("snippet", () => {
    test("centres on the first match in a long message", () => {
        const text = `${"a ".repeat(300)}needle ${"b ".repeat(300)}`;
        const s = snippet({ role: "user", text, lower: text, ts: "", calls: [] }, ["needle"]);
        expect(s).toContain("needle");
        expect(s.startsWith("…")).toBe(true);
        expect(s.endsWith("…")).toBe(true);
    });
});
