import {
    allProjectIds,
    loadSessions,
    parseQuery,
    projectRootOf,
    searchSessions,
    snippet,
    type IndexedSession,
    type SearchMessage,
    type SessionHit,
} from "../../storage/sessionSearch.ts";
import { prettyPath } from "../../ui/path.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";

interface SessionSearchArgs {
    readonly query?: string;
    readonly session_id?: string;
    readonly message?: number;
    readonly count?: number;
    readonly all_projects?: boolean;
    readonly limit?: number;
}

const DEFAULT_SESSIONS = 5;
const MAX_SESSIONS = 20;
const DEFAULT_LIST = 15;
const MAX_LIST = 50;
const DEFAULT_COUNT = 7;
const MAX_COUNT = 30;
const SNIPPETS_PER_SESSION = 3;
const HITS_IN_ONE_SESSION = 10;
const MAX_MESSAGE_CHARS = 2000;
const MIN_ID_PREFIX = 6;

const clamp = (n: number | undefined, fallback: number, max: number): number =>
    Math.max(1, Math.min(max, n ?? fallback));

// A query may hold "quoted phrases" of its own; wrapping it again read as
// `""tool feedback""`.
const quoted = (query: string | undefined): string => {
    const q = (query ?? "").trim();
    return q.includes('"') ? q : `"${q}"`;
};

// With several terms, a session holding just one common word ("Read") counts
// as a match, so the plain count said 242 of 378 and meant nothing. Say how
// many hold every term.
const allTermsNote = (results: readonly SessionHit[], termCount: number): string => {
    if (termCount < 2) return "";
    const all = results.filter((r) => r.coversAll).length;
    return ` (${all} ${all === 1 ? "holds" : "hold"} every term)`;
};

const day = (ts: string): string => ts.slice(0, 16).replace("T", " ");
const dayOf = (ms: number): string => day(new Date(ms).toISOString());

const label = (
    s: IndexedSession,
    ctx: ToolContext,
    roots: ReadonlyMap<string, string | null>,
): string => {
    const parts = [
        s.title ?? "(untitled)",
        dayOf(s.modifiedAt),
        `session ${s.sessionId}`,
        `${s.messages.length} ${s.messages.length === 1 ? "message" : "messages"}`,
    ];
    if (s.sessionId === ctx.sessionId) parts.push("this session");
    if (s.projectId !== ctx.projectId) {
        const root = roots.get(s.projectId);
        parts.push(`project ${root ? prettyPath(root, ctx.cwd) : s.projectId}`);
    }
    return parts.join(" · ");
};

const rolesLine = (index: number, m: SearchMessage): string =>
    `#${index + 1} ${m.role}${m.ts ? ` ${day(m.ts)}` : ""}`;

const renderMessage = (index: number, m: SearchMessage): string => {
    const text =
        m.text.length > MAX_MESSAGE_CHARS
            ? `${m.text.slice(0, MAX_MESSAGE_CHARS)}… (${m.text.length - MAX_MESSAGE_CHARS} more chars)`
            : m.text;
    const calls = m.calls.map((c) => `  → ${c}`).join("\n");
    return [`${rolesLine(index, m)}:`, text, calls].filter((s) => s !== "").join("\n");
};

const projectsInScope = async (ctx: ToolContext, all: boolean): Promise<string[]> =>
    all ? await allProjectIds() : [ctx.projectId];

const rootsOf = async (
    sessions: readonly IndexedSession[],
): Promise<Map<string, string | null>> => {
    const roots = new Map<string, string | null>();
    for (const s of sessions) {
        if (!roots.has(s.projectId)) roots.set(s.projectId, await projectRootOf(s.projectId));
    }
    return roots;
};

const findSession = async (id: string, ctx: ToolContext): Promise<ToolResult<IndexedSession>> => {
    if (id.length < MIN_ID_PREFIX) {
        return {
            ok: false,
            error: `session_id must be at least ${MIN_ID_PREFIX} characters of a session id.`,
        };
    }
    // This project first, so a prefix that is unique here is not made ambiguous by others.
    for (const scope of [[ctx.projectId], await allProjectIds()]) {
        const matches = (await loadSessions(scope)).filter((s) => s.sessionId.startsWith(id));
        if (matches.length === 1) return { ok: true, value: matches[0]! };
        if (matches.length > 1) {
            return {
                ok: false,
                error: `session_id "${id}" matches ${matches.length} sessions: ${matches
                    .slice(0, 5)
                    .map((s) => s.sessionId)
                    .join(", ")}. Give more of the id.`,
            };
        }
    }
    return { ok: false, error: `no session with id "${id}". Search or list sessions to find one.` };
};

const readSession = (s: IndexedSession, message: number | undefined, count: number): string => {
    const total = s.messages.length;
    const anchor = Math.max(1, Math.min(total, message ?? total)) - 1;
    const half = Math.floor((count - 1) / 2);
    let from = message === undefined ? total - count : anchor - half;
    from = Math.max(0, Math.min(from, total - count));
    const to = Math.min(total, from + count);
    const body = s.messages
        .slice(from, to)
        .map((m, i) => renderMessage(from + i, m))
        .join("\n\n");
    const more: string[] = [];
    if (from > 0) more.push(`earlier: message ${Math.max(1, from - half)}`);
    if (to < total) more.push(`later: message ${Math.min(total, to + 1 + half)}`);
    const tail = more.length > 0 ? `\n\n(to keep reading, pass ${more.join(" or ")})` : "";
    return `<session id="${s.sessionId}" title="${s.title ?? ""}" messages="${from + 1}-${to} of ${total}">\n${body}${tail}\n</session>`;
};

const execute = async (rawArgs: unknown, ctx: ToolContext): Promise<ToolResult<string>> => {
    const v = validateArgs<SessionSearchArgs>(rawArgs, SessionSearchTool.schema);
    if (!v.ok) return v;
    // OpenAI's strict mode makes every argument required, so GPT models send
    // "" and 0 for the ones they mean to leave out.
    const given = <T>(x: T | undefined, unset: (x: T) => boolean): T | undefined =>
        x === undefined || unset(x) ? undefined : x;
    const query = given(v.value.query, (s) => s.trim() === "");
    const session_id = given(v.value.session_id, (s) => s.trim() === "");
    const message = given(v.value.message, (n) => n < 1);
    const count = given(v.value.count, (n) => n < 1);
    const limit = given(v.value.limit, (n) => n < 1);
    const all_projects = v.value.all_projects === true;
    const terms = parseQuery(query ?? "");
    if (query !== undefined && query.trim() !== "" && terms.length === 0) {
        return { ok: false, error: "query has no word of two or more letters to search for." };
    }

    if (session_id !== undefined) {
        const found = await findSession(session_id.trim(), ctx);
        if (!found.ok) return found;
        const s = found.value;
        if (terms.length === 0) {
            return {
                ok: true,
                value: readSession(s, message, clamp(count, DEFAULT_COUNT, MAX_COUNT)),
            };
        }
        const hit = searchSessions([s], terms)[0];
        const hits = hit?.hits ?? [];
        if (hits.length === 0)
            return {
                ok: true,
                value: `No message in session ${s.sessionId} matches ${quoted(query)}.`,
            };
        const lines = hits
            .slice(0, HITS_IN_ONE_SESSION)
            .sort((a, b) => a.index - b.index)
            .map(
                (h) =>
                    `${rolesLine(h.index, s.messages[h.index]!)}: ${snippet(s.messages[h.index]!, terms)}`,
            );
        return {
            ok: true,
            value: `${hits.length} ${hits.length === 1 ? "message" : "messages"} in session ${s.sessionId} ${hits.length === 1 ? "matches" : "match"} ${quoted(query)}${hits.length > HITS_IN_ONE_SESSION ? ` (best ${HITS_IN_ONE_SESSION} shown)` : ""}:\n${lines.join("\n")}\n\nRead one with session_id and message.`,
        };
    }

    const sessions = await loadSessions(await projectsInScope(ctx, all_projects));
    const scope = all_projects ? "all projects" : "this project";

    if (terms.length === 0) {
        const listed = clamp(limit, DEFAULT_LIST, MAX_LIST);
        const recent = [...sessions].sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, listed);
        const roots = await rootsOf(recent);
        const lines = recent.map((s, i) => `${i + 1}. ${label(s, ctx, roots)}`);
        return {
            ok: true,
            value:
                recent.length === 0
                    ? `No past sessions in ${scope}.`
                    : `${sessions.length} sessions in ${scope}, most recent first:\n${lines.join("\n")}`,
        };
    }

    const results = searchSessions(sessions, terms);
    if (results.length === 0) {
        return {
            ok: true,
            value: `No session in ${scope} matches ${quoted(query)} (${sessions.length} searched).${all_projects ? "" : " Set all_projects to search every project."}`,
        };
    }
    const best = clamp(limit, DEFAULT_SESSIONS, MAX_SESSIONS);
    const shown = results.slice(0, best);
    const roots = await rootsOf(shown.map((r) => r.session));
    const blocks = shown.map((r, i) => {
        const snippets = r.hits.slice(0, SNIPPETS_PER_SESSION).map((h) => {
            const m = r.session.messages[h.index]!;
            return `   ${rolesLine(h.index, m)}: ${snippet(m, terms)}`;
        });
        const more =
            r.hits.length > SNIPPETS_PER_SESSION
                ? `   (+${r.hits.length - SNIPPETS_PER_SESSION} more matching messages)`
                : "";
        return [`${i + 1}. ${label(r.session, ctx, roots)}`, ...snippets, more]
            .filter((s) => s !== "")
            .join("\n");
    });
    return {
        ok: true,
        value: `${results.length} of ${sessions.length} sessions in ${scope} match ${quoted(query)}${allTermsNote(results, terms.length)}${results.length > best ? `, best ${best} shown` : ""}:\n\n${blocks.join("\n\n")}\n\nRead a session with session_id (and message to read around a match).`,
    };
};

export const SessionSearchTool: Tool = {
    name: "SessionSearch",
    description:
        "Search and read the user's past Ye sessions (conversations), in this project unless all_projects is true, including the current session's history from before compaction. " +
        'With query: finds sessions whose user messages, replies, tool calls or title contain the words, best first, each with up to 3 numbered matching messages; "quoted phrases" match whole. ' +
        "With session_id: reads that session's messages around `message` (a number from the search; default the last ones), or with query too, lists every matching message in it. " +
        'With neither: lists recent sessions. Use it when the user refers to earlier work ("like we did yesterday", "the bug from last week") or you need a decision made in a past session.',
    annotations: { readOnlyHint: true },
    schema: {
        type: "object",
        properties: {
            query: { type: "string" },
            session_id: { type: "string" },
            message: { type: "integer" },
            count: { type: "integer" },
            all_projects: { type: "boolean" },
            limit: { type: "integer" },
        },
    },
    execute,
};
