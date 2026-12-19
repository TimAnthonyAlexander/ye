import { checkpointFile } from "../../storage/index.ts";
import { prettyPath } from "../../ui/path.ts";
import { runFormatter } from "../format.ts";
import { atomicWrite, hashContent } from "../fs.ts";
import { notFoundMessage } from "../pathHints.ts";
import { toAbsolutePath } from "../paths.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";
import { evaluate as evaluateHeuristics } from "./heuristics.ts";
import { applyMatches, findMatches, lineColOf, missHint, type MatchTier } from "./match.ts";

interface EditArgs {
    readonly path: string;
    readonly old_string: string;
    readonly new_string: string;
    readonly replace_all?: boolean;
}

const PREVIEW_RADIUS = 3;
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
const buildMismatchDetail = (original: string, old_string: string): string | null => {
    const m = longestPrefixInText(original, old_string);
    if (!m) return null;
    const fileRegion = original.slice(m.idx, m.idx + old_string.length);
    const d = firstDivergence(old_string, fileRegion);
    if (d === 0) return null;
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

// Render ~PREVIEW_RADIUS lines before and after the change site, with
// 1-indexed line numbers in the same `<padded>\t<content>` format as Read.
const buildPreview = (
    updated: string,
    siteLineIdx: number,
    newStringLineSpan: number,
): { line: number; preview: string } => {
    const lines = updated.split("\n");
    const startLine = Math.max(0, siteLineIdx - PREVIEW_RADIUS);
    const endLine = Math.min(lines.length, siteLineIdx + newStringLineSpan + PREVIEW_RADIUS);
    const preview = lines
        .slice(startLine, endLine)
        .map((l, i) => `${String(startLine + i + 1).padStart(6, " ")}\t${l}`)
        .join("\n");
    return { line: siteLineIdx + 1, preview };
};

const formatEditResult = (
    replacements: number,
    line: number,
    preview: string,
    feedback: readonly string[],
): string => {
    const header = `<edit replacements="${replacements}" line="${line}">`;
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
        const hints = [
            missHint(original, old_string, new_string),
            buildMismatchDetail(original, old_string),
        ].filter((h): h is string => h !== null);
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
    ctx.turnState.readFiles.set(path, { hash: hashContent(updated) });

    const { content: formatted, note } = await runFormatter(path, updated, ctx);

    // Preview renders whatever is on disk now, so a formatter that reflowed the
    // file can't leave the model reading line numbers that have already moved.
    const previewSource = formatted ?? updated;
    const formattedIdx = formatted === null ? -1 : formatted.indexOf(written);
    const siteIdx = formattedIdx === -1 ? first.start : formattedIdx;
    const siteLineIdx = previewSource.slice(0, siteIdx).split("\n").length - 1;
    const newStringLineSpan = written.split("\n").length;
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
        ...feedback,
        ...(note === null ? [] : [note]),
    ];

    return {
        ok: true,
        value: formatEditResult(replace_all ? total : 1, line, preview, notes),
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
