import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { stripNotes } from "../pipeline/systemNote.ts";
import { PROJECTS_DIR, getProjectMetaPath, getProjectSessionsDir } from "./paths.ts";
import { resolveTitle } from "./titleText.ts";

export interface SearchMessage {
    readonly role: "user" | "assistant";
    readonly text: string;
    readonly lower: string;
    readonly ts: string;
    // One line per tool call the reply made, e.g. `Edit src/app.tsx`.
    readonly calls: readonly string[];
}

export interface IndexedSession {
    readonly sessionId: string;
    readonly projectId: string;
    readonly title: string | null;
    readonly modifiedAt: number;
    readonly messages: readonly SearchMessage[];
}

// Only these events carry what a person would search for. Thinking, tool
// results and usage are most of a transcript's bytes and are never parsed.
const WANTED = new Set([
    "user.message",
    "model.text",
    "model.toolCall",
    "tool.start",
    "turn.start",
    "turn.end",
    "session.title",
]);

const TYPE_AT_START = /"type":"([^"]+)"/;

// Text Ye adds to a prompt that the user did not write.
const stripInjected = (text: string): string =>
    stripNotes(text.replace(/<mentioned-files>[\s\S]*?<\/mentioned-files>/g, ""));

const CALL_ARG_KEYS = ["path", "command", "pattern", "query", "url", "prompt", "condition"];
const MAX_CALL_CHARS = 100;

const callLine = (name: string, args: unknown): string => {
    const record =
        typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
    const key = CALL_ARG_KEYS.find((k) => typeof record[k] === "string");
    const arg = key === undefined ? "" : (record[key] as string).replace(/\s+/g, " ");
    const line = arg === "" ? name : `${name} ${arg}`;
    return line.length > MAX_CALL_CHARS ? `${line.slice(0, MAX_CALL_CHARS - 1)}…` : line;
};

export const extractSession = (
    raw: string,
): { title: string | null; messages: SearchMessage[] } => {
    const messages: SearchMessage[] = [];
    let title: string | null = null;
    let text = "";
    let textTs = "";
    let calls: string[] = [];

    const flush = (): void => {
        const trimmed = text.trim();
        if (trimmed !== "" || calls.length > 0) {
            messages.push({
                role: "assistant",
                text: trimmed,
                lower: trimmed.toLowerCase(),
                ts: textTs,
                calls,
            });
        }
        text = "";
        calls = [];
    };

    for (const line of raw.split("\n")) {
        const type = TYPE_AT_START.exec(line.slice(0, 80))?.[1];
        if (type === undefined || !WANTED.has(type)) continue;
        let evt: Record<string, unknown>;
        try {
            evt = JSON.parse(line) as Record<string, unknown>;
        } catch {
            continue;
        }
        const ts = typeof evt.ts === "string" ? evt.ts : "";
        switch (type) {
            case "user.message": {
                flush();
                const content = typeof evt.content === "string" ? stripInjected(evt.content) : "";
                if (content !== "") {
                    messages.push({
                        role: "user",
                        text: content,
                        lower: content.toLowerCase(),
                        ts,
                        calls: [],
                    });
                }
                break;
            }
            case "model.text":
                if (typeof evt.delta === "string") {
                    if (text === "") textTs = ts;
                    text += evt.delta;
                }
                break;
            case "model.toolCall":
                // A past search's own query would otherwise match every later search for it.
                if (typeof evt.name === "string" && evt.name !== "SessionSearch") {
                    if (text === "" && calls.length === 0) textTs = ts;
                    calls.push(callLine(evt.name, evt.args));
                }
                break;
            case "session.title":
                if (typeof evt.title === "string" && evt.title !== "") title = evt.title;
                break;
            default:
                flush();
        }
    }
    flush();
    return { title, messages };
};

const cache = new Map<string, { readonly key: string; readonly session: IndexedSession }>();

const loadSession = async (projectId: string, path: string): Promise<IndexedSession | null> => {
    let info;
    try {
        info = await stat(path);
    } catch {
        return null;
    }
    const key = `${info.mtimeMs}:${info.size}`;
    const hit = cache.get(path);
    if (hit?.key === key) return hit.session;
    let raw: string;
    try {
        raw = await readFile(path, "utf8");
    } catch {
        return null;
    }
    const { title, messages } = extractSession(raw);
    const firstUser = messages.find((m) => m.role === "user")?.text ?? "";
    const session: IndexedSession = {
        sessionId: path.slice(path.lastIndexOf("/") + 1, -".jsonl".length),
        projectId,
        title: firstUser === "" && title === null ? null : resolveTitle(title, firstUser),
        modifiedAt: info.mtimeMs,
        messages,
    };
    cache.set(path, { key, session });
    return session;
};

const listSessionFiles = async (projectId: string): Promise<string[]> => {
    const dir = getProjectSessionsDir(projectId);
    const names = await readdir(dir).catch(() => [] as string[]);
    return names.filter((n) => n.endsWith(".jsonl")).map((n) => join(dir, n));
};

export const loadSessions = async (projectIds: readonly string[]): Promise<IndexedSession[]> => {
    const sessions: IndexedSession[] = [];
    for (const projectId of projectIds) {
        for (const path of await listSessionFiles(projectId)) {
            const session = await loadSession(projectId, path);
            if (session !== null && session.messages.length > 0) sessions.push(session);
        }
    }
    return sessions;
};

export const allProjectIds = async (): Promise<string[]> =>
    (await readdir(PROJECTS_DIR).catch(() => [] as string[])).filter((n) => !n.startsWith("."));

export const projectRootOf = async (projectId: string): Promise<string | null> => {
    try {
        const meta = JSON.parse(await readFile(getProjectMetaPath(projectId), "utf8")) as {
            originalCwd?: unknown;
        };
        return typeof meta.originalCwd === "string" ? meta.originalCwd : null;
    } catch {
        return null;
    }
};

// Words, and "quoted phrases" kept whole. One-letter words match too much to mean anything.
export const parseQuery = (query: string): string[] => {
    const terms: string[] = [];
    const rest = query.toLowerCase().replace(/"([^"]+)"/g, (_, phrase: string) => {
        const p = phrase.trim().replace(/\s+/g, " ");
        if (p !== "") terms.push(p);
        return " ";
    });
    for (const word of rest.split(/[^\p{L}\p{N}_.\-/]+/u)) {
        const w = word.replace(/^[.\-/]+|[.\-/]+$/g, "");
        if (w.length >= 2) terms.push(w);
    }
    return [...new Set(terms)];
};

const countIn = (haystack: string, needle: string): number => {
    let n = 0;
    for (
        let i = haystack.indexOf(needle);
        i !== -1;
        i = haystack.indexOf(needle, i + needle.length)
    )
        n += 1;
    return n;
};

export interface MessageHit {
    readonly index: number;
    readonly score: number;
    readonly matched: readonly string[];
}

export interface SessionHit {
    readonly session: IndexedSession;
    readonly score: number;
    readonly hits: readonly MessageHit[];
    // Every query term occurs somewhere in the session, title included.
    readonly coversAll: boolean;
}

// Ranks sessions by their best messages. A message scores more for each query
// term it holds, rarer terms count more (inverse document frequency over every
// message searched), repeats add a little, and a hit in a tool-call line counts
// a quarter. A hit in the title counts like a strong message.
export const searchSessions = (
    sessions: readonly IndexedSession[],
    terms: readonly string[],
): SessionHit[] => {
    const raw: Array<{
        session: IndexedSession;
        hits: Array<{ index: number; counts: Map<string, number> }>;
        title: string[];
    }> = [];
    const df = new Map<string, number>();
    let docs = 0;
    for (const session of sessions) {
        const hits: Array<{ index: number; counts: Map<string, number> }> = [];
        session.messages.forEach((m, index) => {
            docs += 1;
            const counts = new Map<string, number>();
            const calls = m.calls.length > 0 ? m.calls.join("\n").toLowerCase() : "";
            for (const t of terms) {
                // A file name in a tool call says less than the same word in prose.
                const c = countIn(m.lower, t) + 0.25 * countIn(calls, t);
                if (c > 0) counts.set(t, c);
            }
            if (counts.size === 0) return;
            for (const t of counts.keys()) df.set(t, (df.get(t) ?? 0) + 1);
            hits.push({ index, counts });
        });
        const lowerTitle = session.title?.toLowerCase() ?? "";
        const title = terms.filter((t) => lowerTitle.includes(t));
        if (hits.length > 0 || title.length > 0) raw.push({ session, hits, title });
    }

    const idf = (t: string): number => Math.log(1 + docs / (1 + (df.get(t) ?? 0)));
    const result: SessionHit[] = raw.map(({ session, hits, title }) => {
        const scored: MessageHit[] = hits
            .map(({ index, counts }) => {
                let score = 0;
                for (const [t, c] of counts)
                    score += idf(t) * Math.min(c, 1 + Math.log(Math.max(1, c)));
                // Holding every term beats holding one term many times.
                score *= counts.size / terms.length;
                return { index, score, matched: [...counts.keys()] };
            })
            .sort((a, b) => b.score - a.score || a.index - b.index);
        const titleScore = title.reduce((s, t) => s + idf(t), 0) * (title.length / terms.length);
        const top = scored.slice(0, 3);
        // A session that covers every term across its messages beats one that
        // repeats a single term, even when no one message holds them all.
        const covered = new Set([...title, ...hits.flatMap((h) => [...h.counts.keys()])]).size;
        const coverage = (covered / terms.length) ** 2;
        const score =
            coverage *
            (Math.max(titleScore, top[0]?.score ?? 0) +
                0.25 * top.slice(1).reduce((s, h) => s + h.score, 0));
        return { session, score, hits: scored, coversAll: covered === terms.length };
    });
    return result.sort((a, b) => b.score - a.score || b.session.modifiedAt - a.session.modifiedAt);
};

const SNIPPET_CHARS = 220;

export const snippet = (message: SearchMessage, terms: readonly string[]): string => {
    const source = message.text !== "" ? message.text : message.calls.join("; ");
    const lower = source.toLowerCase();
    const at = terms
        .map((t) => lower.indexOf(t))
        .filter((i) => i !== -1)
        .sort((a, b) => a - b)[0];
    const flat = (s: string): string => s.replace(/\s+/g, " ").trim();
    if (at === undefined || source.length <= SNIPPET_CHARS) {
        const f = flat(source);
        return f.length > SNIPPET_CHARS ? `${f.slice(0, SNIPPET_CHARS)}…` : f;
    }
    const start = Math.max(0, at - Math.floor(SNIPPET_CHARS / 3));
    const end = Math.min(source.length, start + SNIPPET_CHARS);
    return `${start > 0 ? "…" : ""}${flat(source.slice(start, end))}${end < source.length ? "…" : ""}`;
};

export const _clearSessionSearchCache = (): void => cache.clear();
