import { isImageToolValue } from "../images/types.ts";
import type { ToolRefusal } from "../pipeline/events.ts";
import type { ToolResult } from "../tools/index.ts";
import { prettyPath } from "../ui/path.ts";
import { cellWidth, cutEnd, cutMiddle } from "../ui/textWidth.ts";

const str = (a: Record<string, unknown>, key: string): string =>
    typeof a[key] === "string" ? (a[key] as string) : "";

const firstLine = (s: string): string => {
    const nl = s.indexOf("\n");
    return (nl === -1 ? s : s.slice(0, nl)).trim();
};

const urlArgument = (raw: string): string => {
    try {
        const u = new URL(raw);
        const path = u.pathname === "/" ? "" : u.pathname;
        return `${u.host}${path}${u.search}`;
    } catch {
        return raw;
    }
};

// The one argument that tells a reader what the call was about.
export const summarizeArgs = (name: string, args: unknown): string => {
    if (typeof args !== "object" || args === null) return "";
    const a = args as Record<string, unknown>;
    switch (name) {
        case "Bash":
            return firstLine(str(a, "command"));
        case "Read":
        case "Write":
        case "Edit":
        case "Transcribe":
        case "Speak": {
            const path = str(a, "path");
            return path.length > 0 ? prettyPath(path) : "";
        }
        case "Glob":
            return str(a, "pattern");
        case "Grep": {
            const pattern = str(a, "pattern");
            const path = str(a, "path");
            return pattern.length > 0 && path.length > 0
                ? `${pattern} in ${prettyPath(path)}`
                : pattern;
        }
        case "WebSearch": {
            const query = str(a, "query");
            return query.length > 0 ? `"${query}"` : "";
        }
        case "WebFetch": {
            const url = str(a, "url");
            return url.length > 0 ? urlArgument(url) : "";
        }
        case "Monitor": {
            const condition = firstLine(str(a, "condition"));
            if (condition.length > 0) return condition;
            const at = str(a, "at");
            return at.length > 0 ? `at ${at}` : "";
        }
        case "AskUserQuestion":
            return str(a, "question");
        case "Task": {
            const kind = str(a, "kind");
            const prompt = firstLine(str(a, "prompt"));
            return kind && prompt ? `${kind}: ${prompt}` : prompt;
        }
        default:
            return name.startsWith("mcp__") ? mcpArgs(a) : "";
    }
};

// An MCP tool's arguments mean nothing Ye knows of, so the line shows the
// scalar ones as written: `key=WEB-12, limit=20`.
const mcpArgs = (a: Record<string, unknown>): string =>
    Object.entries(a)
        .filter(([, v]) => ["string", "number", "boolean"].includes(typeof v))
        .map(([k, v]) => `${k}=${firstLine(String(v))}`)
        .join(", ");

// `mcp__tola__get_task` reads as `tola:get_task`. The server name is split off
// at the first `__` after the prefix; normalized names never contain `__`
// unless the server's own name did, and then the split is only cosmetic.
export const displayToolName = (name: string): string => {
    if (!name.startsWith("mcp__")) return name;
    const rest = name.slice(5);
    const cut = rest.indexOf("__");
    return cut === -1 ? rest : `${rest.slice(0, cut)}:${rest.slice(cut + 2)}`;
};

// WebFetch's argument is a URL, whose host and last path segment both matter,
// so it is cut in the middle; everything else keeps its start.
export const middleCut = (name: string): boolean => name === "WebFetch";

export type SizeTone = "muted" | "danger";

export interface ResultSize {
    readonly text: string;
    readonly tone: SizeTone;
}

const plural = (n: number, one: string, many: string = `${one}s`): string =>
    `${n} ${n === 1 ? one : many}`;

// Results come back live as the tool's own value and on resume as the JSON
// text the transcript stored, so object-valued results are read from either.
const objectValue = (value: unknown): Record<string, unknown> | null => {
    if (typeof value === "object" && value !== null) return value as Record<string, unknown>;
    if (typeof value !== "string" || !value.startsWith("{")) return null;
    try {
        const parsed: unknown = JSON.parse(value);
        return typeof parsed === "object" && parsed !== null
            ? (parsed as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
};

const readSize = (text: string): ResultSize | null => {
    const image = /^<read path="[^"]*" image="image\/(\w+)" size="(\d+x\d+)"/.exec(text);
    if (image) return { text: `${image[1]} image ${image[2]}`, tone: "muted" };
    const m = /^<read path="[^"]*" lines="(\d+)" range="(\d+)-(\d+)"( unchanged="true")?>/.exec(
        text,
    );
    if (!m) return null;
    if (m[4] !== undefined) return { text: "unchanged", tone: "muted" };
    const total = Number(m[1]);
    const shown = Number(m[2]) === 0 ? 0 : Number(m[3]) - Number(m[2]) + 1;
    return {
        text: shown >= total ? plural(total, "line") : `${shown} of ${plural(total, "line")}`,
        tone: "muted",
    };
};

const isTrailer = (line: string): boolean => line.startsWith("…");

const grepSize = (text: string, args: Record<string, unknown>): ResultSize | null => {
    if (!text.startsWith("<grep")) return null;
    if (text.startsWith('<grep exit_code="1">')) return { text: "no hits", tone: "muted" };
    const lines = text
        .split("\n")
        .slice(1)
        .filter((l) => l.length > 0 && !isTrailer(l));
    if (lines.length === 0) return { text: "no hits", tone: "muted" };
    const mode = str(args, "output_mode") || "content";
    if (mode === "files_with_matches") return { text: plural(lines.length, "file"), tone: "muted" };
    if (mode === "count") {
        const hits = lines.reduce((n, l) => n + (Number(/(\d+)$/.exec(l)?.[1]) || 0), 0);
        return {
            text: `${plural(hits, "hit")} · ${plural(lines.length, "file")}`,
            tone: "muted",
        };
    }
    // A search of one file prints `line:text` with no path, so a line without a
    // `path:N:` prefix belongs to that one file.
    const files = new Set<string>();
    for (const l of lines) {
        files.add(/^\d+:/.test(l) ? "" : (/^(.*?):\d+:/.exec(l)?.[1] ?? ""));
    }
    return {
        text: `${plural(lines.length, "hit")} · ${plural(files.size, "file")}`,
        tone: "muted",
    };
};

// A path per line, ending in `… N more files` when there are more; transcripts
// from before that format hold `{ paths, truncated }`.
const globSize = (value: unknown): ResultSize | null => {
    const v = objectValue(value);
    if (v !== null && Array.isArray(v["paths"])) {
        const n = v["paths"].length;
        return { text: `${plural(n, "file")}${v["truncated"] === true ? "+" : ""}`, tone: "muted" };
    }
    if (typeof value !== "string") return null;
    if (value === "No files found") return { text: "no files", tone: "muted" };
    const lines = value.split("\n");
    const more = /^… (\d+) more files?/.exec(lines[lines.length - 1] ?? "");
    const shown = plural(more === null ? lines.length : lines.length - 1, "file");
    return { text: more === null ? shown : `${shown} · ${more[1]} more`, tone: "muted" };
};

const webSearchSize = (text: string): ResultSize | null => {
    const lines = text.split("\n");
    const engine = /^results from (.+)$/.exec(lines[0] ?? "")?.[1];
    if (engine === undefined) return null;
    const n = lines.filter((l) => l.startsWith("- [")).length;
    return { text: `${plural(n, "result")} · ${engine}`, tone: "muted" };
};

const bytesLabel = (bytes: number): string =>
    bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`;

const bashSize = (text: string): ResultSize | null => {
    const code = Number(/^<bash exit_code="(-?\d+)"/.exec(text)?.[1] ?? "0");
    return code === 0 ? null : { text: `exit ${code}`, tone: "danger" };
};

// The dim size after the argument: how much came back, or for Bash, a
// non-zero exit. Null where the tool has nothing worth a number.
export const resultSize = (
    name: string,
    args: unknown,
    result: ToolResult | undefined,
): ResultSize | null => {
    if (!result || !result.ok) return null;
    const a = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
    const text =
        typeof result.value === "string"
            ? result.value
            : isImageToolValue(result.value)
              ? result.value.text
              : "";
    switch (name) {
        case "Read":
            return readSize(text);
        case "Grep":
            return grepSize(text, a);
        case "Glob":
            return globSize(result.value);
        case "WebSearch":
            return webSearchSize(text);
        case "WebFetch":
            return text.length > 0
                ? { text: bytesLabel(Buffer.byteLength(text, "utf8")), tone: "muted" }
                : null;
        case "Bash":
            return bashSize(text);
        case "Transcribe": {
            const m = /^<transcribe [^>]*audio="([^"]+)"[^>]*segments="(\d+)"/.exec(text);
            return m === null
                ? null
                : { text: `${m[1]} audio · ${plural(Number(m[2]), "phrase")}`, tone: "muted" };
        }
        case "Speak": {
            const m = / · ([\d.]+)s of speech/.exec(text);
            return m === null ? null : { text: `${m[1]}s of speech`, tone: "muted" };
        }
        default:
            return null;
    }
};

export interface DiffStat {
    readonly added: number;
    readonly removed: number;
}

// Write over an existing file reports its own counts; a new file has none and
// shows no stat, since `+40 −0` would only restate the line count.
export const writeDiffStat = (result: ToolResult | undefined): DiffStat | null => {
    if (!result || !result.ok) return null;
    if (typeof result.value === "string" && result.value.startsWith("<write ")) {
        const m = / added="(\d+)" removed="(\d+)"/.exec(result.value);
        return m === null ? null : { added: Number(m[1]), removed: Number(m[2]) };
    }
    // Transcripts from before the header hold `{ bytes, added, removed }`.
    const v = objectValue(result.value);
    if (v === null || typeof v["added"] !== "number" || typeof v["removed"] !== "number") {
        return null;
    }
    return { added: v["added"], removed: v["removed"] };
};

// How many occurrences an Edit replaced, from the `<edit replacements="N">`
// header its result starts with; 1 when the result does not say.
export const editReplacements = (result: ToolResult | undefined): number => {
    if (!result || !result.ok || typeof result.value !== "string") return 1;
    const n = Number(/^<edit replacements="(\d+)"/.exec(result.value)?.[1]);
    return Number.isInteger(n) && n > 0 ? n : 1;
};

// A zero side is noise (`+16 −0`), so only the sides that changed are shown.
export const diffStatText = (
    stat: DiffStat,
): { readonly add: string | null; readonly del: string | null } => ({
    add: stat.added > 0 ? `+${stat.added}` : null,
    del: stat.removed > 0 ? `−${stat.removed}` : null,
});

export const diffStatWidth = (text: ReturnType<typeof diffStatText>): number => {
    const parts = [text.add, text.del].filter((p): p is string => p !== null);
    return parts.length === 0 ? 0 : 2 + cellWidth(parts.join(" "));
};

export interface FailureView {
    readonly glyph: string;
    readonly role: "danger" | "warning";
}

export const failureView = (refusal: ToolRefusal | undefined): FailureView => {
    switch (refusal) {
        case "denied":
            return { glyph: "⊘", role: "warning" };
        case "blocked":
            return { glyph: "⊗", role: "warning" };
        case undefined:
            return { glyph: "✗", role: "danger" };
    }
};

// Collapsed error: the first non-empty line, cut to `width`, with the Ctrl+O
// hint only when there is more to see. Replayed errors carry the `Error: `
// prefix the transcript stored; it says nothing the ✗ doesn't.
export const collapsedErrorLine = (error: string, width: number): string => {
    const text = error.replace(/^Error: /, "");
    const lines = text.split("\n").filter((l) => l.trim().length > 0);
    const head = (lines[0] ?? "").trim();
    const hint = " · ctrl+o";
    if (lines.length <= 1 && cellWidth(head) <= width) return head;
    return `${cutEnd(head, Math.max(1, width - hint.length))}${hint}`;
};

export interface ToolLineParts {
    readonly name: string;
    readonly arg: string;
    readonly middle: boolean;
    // Width of everything after the argument (size, stat, thought, answer),
    // which is kept whole: the argument is what gets cut.
    readonly tailWidth: number;
    // The glyph and any running timer before the name.
    readonly leadWidth: number;
}

const SEPARATOR = " · ";

// The argument as it fits a `width`-column line, or "" when not even a
// few characters of it would.
export const fitArgument = (parts: ToolLineParts, width: number): string => {
    if (parts.arg.length === 0) return "";
    const room =
        width - parts.leadWidth - cellWidth(parts.name) - SEPARATOR.length - parts.tailWidth;
    if (room < 4) return "";
    return parts.middle ? cutMiddle(parts.arg, room) : cutEnd(parts.arg, room);
};

export const formatThought = (ms: number): string | null => {
    const sec = Math.floor(ms / 1000);
    if (sec < 1) return null;
    if (sec < 60) return `${sec}s thought`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s === 0 ? `${m}m thought` : `${m}m ${s}s thought`;
};
