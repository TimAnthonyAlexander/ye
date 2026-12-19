import { checkpointFile } from "../../storage/index.ts";
import { prettyPath } from "../../ui/path.ts";
import { runFormatter } from "../format.ts";
import { atomicWrite, hashContent, recordFile } from "../fs.ts";
import { notFoundMessage } from "../pathHints.ts";
import { toAbsolutePath } from "../paths.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";
import { evaluate as evaluateHeuristics } from "./heuristics.ts";
import {
    applyMatches,
    findMatches,
    lineColOf,
    missHint,
    type Match,
    type MatchTier,
} from "./match.ts";

interface EditArgs {
    readonly path: string;
    readonly old_string: string;
    readonly new_string: string;
    readonly replace_all?: boolean;
}

const PREVIEW_RADIUS = 3;
const MAX_PREVIEW_SPAN = 20;
const PREVIEW_SPAN_ENDS = 5;
const MAX_LISTED_LINES = 30;
const MAX_OCCURRENCE_LOCATIONS = 3;
const MIN_PREFIX_FOR_DIAGNOSTIC = 10;
const DIVERGENCE_WINDOW = 24;

// Binary-search the longest prefix of `needle` that appears anywhere in
// `text`. Used to localise a near-miss when an exact match fails so we can
// point the model at the actual divergence rather than a generic "not
// found".
const longestPrefixInText = (text: string, needle: string): { idx: number; len: number } | null => {
    let lo = 1;
    let hi = needle.length;
    let best = 0;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (text.includes(needle.slice(0, mid))) {
            best = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    if (best < MIN_PREFIX_FOR_DIAGNOSTIC) return null;
    return { idx: text.indexOf(needle.slice(0, best)), len: best };
};

const firstDivergence = (a: string, b: string): number => {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
        if (a.charCodeAt(i) !== b.charCodeAt(i)) return i;
    }
    return n;
};

// Render a tight, JSON-escaped window around the mismatch point. JSON
// representation makes backslashes (`\\`), tabs (`\t`), and other control
// chars countable byte-for-byte, which the model's display layer otherwise
// collapses (`\\` → `\`) and can't reliably reason about.
// Where escaping goes wrong: a doubled backslash, a quote style, a tab for
// spaces, an invisible character.
const ESCAPING_CHAR = /[\\"'`\t \u00a0\u2018-\u201f]/;

// A shared start of 13 chars (`export const `) says nothing about where the
// text went. The window is shown when the shared part is most of old_string,
// or the difference is the kind of character escaping gets wrong.
const isNearMiss = (old_string: string, fileRegion: string, d: number): boolean =>
    d * 2 >= old_string.length ||
    ESCAPING_CHAR.test(old_string[d] ?? "") ||
    ESCAPING_CHAR.test(fileRegion[d] ?? "");

const NOTHING_CLOSE =
    "Nothing in the file is close to old_string; it may not be in this file at all. Grep for a distinctive part of it, or Read the file again.";

const buildMismatchDetail = (original: string, old_string: string): string | null => {
    const m = longestPrefixInText(original, old_string);
    if (!m) return NOTHING_CLOSE;
    const fileRegion = original.slice(m.idx, m.idx + old_string.length);
    const d = firstDivergence(old_string, fileRegion);
    if (d === 0) return null;
    if (!isNearMiss(old_string, fileRegion, d)) return NOTHING_CLOSE;
    const start = Math.max(0, d - DIVERGENCE_WINDOW);
    const yourEnd = Math.min(old_string.length, d + DIVERGENCE_WINDOW);
    const fileEnd = Math.min(fileRegion.length, d + DIVERGENCE_WINDOW);
    const yourSlice = old_string.slice(start, yourEnd);
    const fileSlice = fileRegion.slice(start, fileEnd);
    const fileOffset = m.idx + d;
    const upToDiverge = original.slice(0, fileOffset);
    const lineNo = upToDiverge.split("\n").length;
    const colNo = fileOffset - (upToDiverge.lastIndexOf("\n") + 1) + 1;
    return (
        `Matched first ${d} chars, diverged at line ${lineNo}:${colNo}. ` +
        `Compare these JSON-escaped windows byte-for-byte (\\\\ is one literal backslash):\n` +
        `  yours: ${JSON.stringify(yourSlice)}\n` +
        `  file:  ${JSON.stringify(fileSlice)}`
    );
};

const TIER_NOTES: Readonly<Record<MatchTier, string | null>> = {
    exact: null,
    "line-endings":
        "matched: old_string matched once the file's CRLF line endings were read as LF; new_string was written with CRLF",
    unicode:
        "matched: old_string matched only after typographic quotes, dashes and spaces were treated as plain ones; check the result",
    "trailing-whitespace":
        "matched: old_string matched only after trailing whitespace was ignored on each line; check the result",
};

const CURLY_NOTE =
    "quotes: the matched text uses curly quotes, so new_string's straight quotes were written as curly ones";

const curlyCount = (text: string): number => text.split(/[\u2018\u2019\u201c\u201d]/).length - 1;

const BOM = "\uFEFF";

// Bun's text() drops a BOM and turns invalid UTF-8 into U+FFFD, either of
// which an edit would then write back to disk.
const readUtf8 = async (path: string): Promise<{ text: string; bom: boolean } | null> => {
    const bytes = await Bun.file(path).bytes();
    const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    try {
        return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), bom };
    } catch {
        return null;
    }
};

// Render ~PREVIEW_RADIUS lines before and after the change site, numbered like
// Read. A long replacement shows only its ends: the model just wrote the middle,
// and echoing it back doubled the cost of every large edit.
const buildPreview = (
    updated: string,
    siteLineIdx: number,
    newStringLineSpan: number,
): { line: number; preview: string } => {
    const lines = updated.split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
    const startLine = Math.max(0, siteLineIdx - PREVIEW_RADIUS);
    const endLine = Math.min(lines.length, siteLineIdx + newStringLineSpan + PREVIEW_RADIUS);
    const numbered = (from: number, to: number): string[] =>
        lines.slice(from, to).map((l, i) => `${from + i + 1}\t${l}`);
    if (newStringLineSpan <= MAX_PREVIEW_SPAN) {
        return { line: siteLineIdx + 1, preview: numbered(startLine, endLine).join("\n") };
    }
    const headEnd = siteLineIdx + PREVIEW_SPAN_ENDS;
    const tailStart = siteLineIdx + newStringLineSpan - PREVIEW_SPAN_ENDS;
    const preview = [
        ...numbered(startLine, headEnd),
        `… ${tailStart - headEnd} more lines of new_string`,
        ...numbered(tailStart, endLine),
    ].join("\n");
    return { line: siteLineIdx + 1, preview };
};

// Lines each replacement of a replace_all starts on, in the edited file.
const replacedLines = (
    original: string,
    matches: readonly Match[],
    replacementFor: (match: Match) => string,
): readonly number[] => {
    const breaks = (text: string): number => text.split("\n").length - 1;
    let line = 1;
    let counted = 0;
    let shift = 0;
    return matches.map((m) => {
        line += breaks(original.slice(counted, m.start));
        counted = m.start;
        const at = line + shift;
        shift += breaks(replacementFor(m)) - breaks(original.slice(m.start, m.end));
        return at;
    });
};

const formatLines = (lines: readonly number[]): string =>
    lines.length > MAX_LISTED_LINES
        ? `${lines.slice(0, MAX_LISTED_LINES).join(",")},…`
        : lines.join(",");

const formatEditResult = (
    replacements: number,
    line: number,
    preview: string,
    feedback: readonly string[],
    sites: readonly number[] | null,
): string => {
    const listed = sites === null ? "" : ` lines="${formatLines(sites)}"`;
    const header = `<edit replacements="${replacements}" line="${line}"${listed}>`;
    const sections = [header, preview];
    if (feedback.length > 0) {
        const items = feedback.map((m) => `- ${m}`).join("\n");
        sections.push(`<feedback>\n${items}\n</feedback>`);
    }
    return sections.join("\n");
};

const execute = async (rawArgs: unknown, ctx: ToolContext): Promise<ToolResult<string>> => {
    const v = validateArgs<EditArgs>(rawArgs, EditTool.schema);
    if (!v.ok) return v;
    const { old_string, new_string, replace_all = false } = v.value;
    const path = toAbsolutePath(v.value.path, ctx.cwd);

    if (old_string === "") {
        return { ok: false, error: "old_string must not be empty" };
    }
    if (old_string === new_string) {
        return { ok: false, error: "old_string and new_string are identical" };
    }
    const display = prettyPath(path, ctx.cwd);
    const file = Bun.file(path);
    if (!(await file.exists())) {
        return { ok: false, error: await notFoundMessage(path, ctx.cwd) };
    }
    const entry = ctx.turnState.readFiles.get(path);
    if (!entry) {
        return {
            ok: false,
            error: `Read ${display} before editing it.`,
        };
    }

    const decoded = await readUtf8(path);
    if (decoded === null) {
        return {
            ok: false,
            error: `${display} is not valid UTF-8, so Edit would corrupt the characters it cannot decode. Change it another way, or ask the user.`,
        };
    }
    const original = decoded.text;
    if (hashContent(original) !== entry.hash) {
        return {
            ok: false,
            error: `${display} has been modified since you last Read it. Re-Read the file before editing.`,
        };
    }

    const { tier, matches, replacementFor } = findMatches(original, old_string, new_string);
    const total = matches.length;
    if (total === 0) {
        const lines = missHint(original, old_string, new_string);
        // The closest lines answer it already; "nothing is close" would contradict them.
        const detail = buildMismatchDetail(original, old_string);
        const hints = [lines, lines !== null && detail === NOTHING_CLOSE ? null : detail].filter(
            (h): h is string => h !== null,
        );
        return {
            ok: false,
            error: [
                `old_string not found in ${display}. It must match the file exactly, including indentation.`,
                ...hints,
            ].join("\n"),
        };
    }
    if (total > 1 && !replace_all) {
        const locations = matches
            .slice(0, MAX_OCCURRENCE_LOCATIONS)
            .map((m) => lineColOf(original, m.start));
        const more = total > locations.length ? ` (+${total - locations.length} more)` : "";
        return {
            ok: false,
            error: `old_string matches ${total} occurrences at line:col ${locations.join(", ")}${more} in ${display}. Add surrounding context to make it unique, or set replace_all: true.`,
        };
    }

    const first = matches[0]!;
    const written = replacementFor(first);
    const updated = applyMatches(original, replace_all ? matches : [first], replacementFor);
    if (updated === original) {
        return {
            ok: false,
            error: `the edit leaves ${display} unchanged: the matched text already reads as new_string once line endings follow the file. To change line endings themselves, quote them exactly with \\r.`,
        };
    }

    await checkpointFile({
        projectId: ctx.projectId,
        sessionId: ctx.sessionId,
        turnIndex: ctx.turnIndex,
        path,
    });
    await atomicWrite(path, decoded.bom ? BOM + updated : updated, { preserveMode: true });
    await recordFile(ctx.turnState, path, updated);

    const { content: formatted, note } = await runFormatter(path, updated, ctx);

    // Preview renders whatever is on disk now, so a formatter that reflowed the
    // file can't leave the model reading line numbers that have already moved.
    const previewSource = formatted ?? updated;
    const formattedIdx = formatted === null ? -1 : formatted.indexOf(written);
    const siteIdx = formattedIdx === -1 ? first.start : formattedIdx;
    const siteLineIdx = previewSource.slice(0, siteIdx).split("\n").length - 1;
    // A replacement ending in a newline ends at the start of the next line,
    // which is not part of it.
    const newStringLineSpan = Math.max(1, written.replace(/\r?\n$/, "").split("\n").length);
    const { line, preview } = buildPreview(previewSource, siteLineIdx, newStringLineSpan);

    const feedback = evaluateHeuristics({
        original,
        updated,
        old_string,
        new_string: written,
        replace_all,
    });
    const tierNote = TIER_NOTES[tier];
    const notes = [
        ...(tierNote === null ? [] : [tierNote]),
        ...(curlyCount(written) > curlyCount(new_string) ? [CURLY_NOTE] : []),
        ...feedback,
        ...(note === null ? [] : [note]),
    ];

    return {
        ok: true,
        value: formatEditResult(
            replace_all ? total : 1,
            line,
            preview,
            notes,
            replace_all && total > 1 && formatted === null
                ? replacedLines(original, matches, replacementFor)
                : null,
        ),
    };
};

export const EditTool: Tool = {
    name: "Edit",
    description:
        "Exact-string replace in a file. Requires prior Read of the same file in this session. " +
        "If the file was modified externally since the last Read (formatter, another process, user edit), " +
        "the call is rejected and you must Read again. Use replace_all to replace every occurrence. " +
        "Write line breaks as \\n: a CRLF file is matched and kept CRLF. With no exact match the edit retries " +
        "treating typographic quotes, dashes and spaces as plain ones, then ignoring trailing whitespace per line, " +
        "and says so in the result. A miss shows the closest lines in the file.",
    annotations: { readOnlyHint: false },
    schema: {
        type: "object",
        required: ["path", "old_string", "new_string"],
        properties: {
            path: { type: "string" },
            old_string: { type: "string" },
            new_string: { type: "string" },
            replace_all: { type: "boolean" },
        },
    },
    execute,
};
