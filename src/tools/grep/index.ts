import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { prettyPath } from "../../ui/path.ts";
import { notFoundMessage } from "../pathHints.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";
import { grepFallback } from "./fallback.ts";

type GrepMode = "content" | "files_with_matches" | "count";

interface GrepArgs {
    readonly pattern: string;
    readonly path?: string;
    readonly output_mode?: GrepMode;
    readonly type?: string; // ripgrep --type filter, e.g. "ts"
    readonly glob?: string; // path glob filter
    readonly case_insensitive?: boolean;
    readonly multiline?: boolean;
    readonly head_limit?: number;
    readonly offset?: number;
}

interface SearchOpts {
    readonly pattern: string;
    readonly root: string;
    readonly mode: GrepMode;
    readonly type?: string;
    readonly glob?: string;
    readonly case_insensitive?: boolean;
    readonly multiline?: boolean;
    readonly fixed?: boolean;
    readonly maxPerFile?: number;
}

const OUTPUT_CAP = 32_000;
const HINT_LINES = 3;
const HINT_LINE_CHARS = 200;

const truncate = (text: string): string =>
    text.length > OUTPUT_CAP
        ? `${text.slice(0, OUTPUT_CAP)}\n…(truncated, ${text.length - OUTPUT_CAP} more chars)`
        : text;

const splitLines = (stdout: string): string[] => {
    const lines = stdout.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    return lines;
};

// Claude Code's paging keys. `head_limit` alone only shrinks an answer the char
// cap would bound anyway, but `offset` is how a model asks for page two: dropped,
// it would be handed page one again and read it as new results. Both apply to
// output lines, after the search, so rg and the fallback agree.
export const pageLines = (
    stdout: string,
    offset: number | undefined,
    headLimit: number | undefined,
): string => {
    if ((offset ?? 0) <= 0 && (headLimit ?? 0) <= 0) return stdout;
    const lines = splitLines(stdout);
    const start = Math.max(0, offset ?? 0);
    const end = headLimit !== undefined && headLimit > 0 ? start + headLimit : lines.length;
    const page = lines.slice(start, end);
    const rest = lines.length - Math.min(end, lines.length);
    const tail =
        rest > 0
            ? [
                  `… ${rest} more ${rest === 1 ? "line" : "lines"} (pass offset: ${end} for the next page)`,
              ]
            : [];
    return [...page, ...tail].join("\n");
};

// rg prints every path with the search root as given, and the root arrives
// absolute. Paths are rewritten the way Glob writes them, relative inside the
// working directory and ~/ under home, so the two tools agree and every hit
// does not repeat the project's absolute path.
export const displayPaths = (stdout: string, root: string, cwd: string): string => {
    const from = `${root}/`;
    const shown = prettyPath(root, cwd);
    const to = shown === "." ? "" : `${shown}/`;
    if (from === to || stdout.length === 0) return stdout;
    return stdout
        .split("\n")
        .map((l) => (l.startsWith(from) ? to + l.slice(from.length) : l))
        .join("\n");
};

const flagsForMode = (mode: GrepMode): string[] => {
    switch (mode) {
        case "files_with_matches":
            return ["-l"];
        case "count":
            return ["-c"];
        case "content":
            return ["-n"];
    }
};

// Bun throws synchronously when the binary isn't on PATH. The message looks
// like: Executable not found in $PATH: "rg". Windows installs often lack rg, so
// detect this and switch to the pure-Bun fallback instead of failing the tool.
const isMissingRipgrep = (e: unknown): boolean =>
    e instanceof Error && /not found|ENOENT/i.test(e.message);

const runRipgrep = async (opts: SearchOpts, ctx: ToolContext): Promise<string> => {
    const argv = ["rg", "--no-heading", "--color", "never", ...flagsForMode(opts.mode)];
    if (opts.type) argv.push("-t", opts.type);
    if (opts.glob) argv.push("-g", opts.glob);
    if (opts.case_insensitive) argv.push("-i");
    if (opts.multiline) argv.push("-U", "--multiline-dotall");
    if (opts.fixed) argv.push("-F");
    if (opts.maxPerFile !== undefined) argv.push("-m", String(opts.maxPerFile));
    argv.push("-e", opts.pattern, opts.root);

    const proc = Bun.spawn({
        cmd: argv,
        cwd: ctx.cwd,
        stdout: "pipe",
        stderr: "pipe",
        signal: ctx.signal,
    });

    const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
    ]);
    const exitCode = await proc.exited;

    // ripgrep: exit 1 = no matches (not an error)
    if (exitCode !== 0 && exitCode !== 1) {
        throw new Error(stderr.trim() || `rg exited with code ${exitCode}`);
    }
    return stdout;
};

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const search = async (opts: SearchOpts, ctx: ToolContext): Promise<string> => {
    try {
        return await runRipgrep(opts, ctx);
    } catch (e) {
        if (!isMissingRipgrep(e)) throw e;
    }
    return grepFallback({
        pattern: opts.fixed ? escapeRegex(opts.pattern) : opts.pattern,
        root: opts.root,
        mode: opts.mode,
        type: opts.type,
        glob: opts.glob,
        case_insensitive: opts.case_insensitive,
        multiline: opts.multiline,
        signal: ctx.signal,
    });
};

// Words a guessed declaration gets wrong; the name next to them is what it is
// usually right about.
const KEYWORDS = new Set([
    "export",
    "default",
    "function",
    "const",
    "let",
    "var",
    "class",
    "interface",
    "type",
    "enum",
    "import",
    "from",
    "async",
    "await",
    "return",
    "static",
    "public",
    "private",
    "protected",
    "readonly",
    "abstract",
    "extends",
    "implements",
    "def",
    "func",
    "pub",
    "struct",
    "impl",
    "trait",
    "self",
    "this",
    "new",
]);

// The longest name in a pattern that is not a keyword, once regex escapes are
// dropped. `export function foo` misses when foo is declared `export const`,
// and `foo` alone finds it.
export const identifierOf = (pattern: string): string | null => {
    const words = pattern.replace(/\\./g, " ").match(/[A-Za-z_$][\w$]*/g) ?? [];
    const best = words
        .filter((w) => !KEYWORDS.has(w))
        .reduce<string>((a, w) => (w.length > a.length ? w : a), "");
    return best.length >= 3 && best !== pattern ? best : null;
};

interface Variant {
    readonly label: string;
    readonly opts: SearchOpts;
}

const quoteCode = (s: string): string => (s.includes("`") ? `"${s}"` : `\`${s}\``);

const cutLine = (l: string): string =>
    l.length > HINT_LINE_CHARS ? `${l.slice(0, HINT_LINE_CHARS)}…` : l;

// A search that found nothing is retried the ways a pattern usually goes
// wrong, and whatever those find is shown, so the next call can be the right
// one instead of another guess. Only runs on a miss.
const nearMisses = async (
    base: SearchOpts,
    args: GrepArgs,
    ctx: ToolContext,
): Promise<string[]> => {
    const variants: Variant[] = [];
    const ident = identifierOf(base.pattern);
    if (ident !== null) {
        variants.push({
            label: `${quoteCode(ident)} alone (any case)`,
            opts: { ...base, pattern: ident, fixed: true, case_insensitive: true },
        });
    }
    if (!args.case_insensitive && /[A-Za-z]/.test(base.pattern)) {
        variants.push({
            label: "with case_insensitive",
            opts: { ...base, case_insensitive: true },
        });
    }
    if (args.type || args.glob) {
        variants.push({
            label: `without the ${[args.type ? "type" : "", args.glob ? "glob" : ""].filter(Boolean).join(" and ")} filter`,
            opts: { ...base, type: undefined, glob: undefined },
        });
    }
    const notes: string[] = [];
    const found = await Promise.all(
        variants.map(async (v) => {
            try {
                const out = await search({ ...v.opts, mode: "content", maxPerFile: 1 }, ctx);
                return splitLines(displayPaths(out, base.root, ctx.cwd)).slice(0, HINT_LINES);
            } catch {
                return [];
            }
        }),
    );
    const tried: string[] = [];
    variants.forEach((v, i) => {
        const lines = found[i]!;
        if (lines.length === 0) {
            tried.push(v.label);
            return;
        }
        notes.push(`Retried ${v.label}, which matches:`);
        notes.push(...lines.map((l) => `  ${cutLine(l)}`));
    });
    if (tried.length > 0) notes.push(`No match either: ${tried.join("; ")}.`);
    return notes;
};

// rg's errors describe rg; the fix has to be said in this tool's terms.
const explainError = (message: string): string => {
    if (/regex parse error|invalid regex/.test(message)) {
        return `${message}\nThe pattern is a regex: to match ( ) [ ] { } . * + ? | ^ $ or \\ literally, put a backslash before it, e.g. \`foo\\(\`.`;
    }
    if (/unrecognized file type/.test(message)) {
        return `${message}\n\`type\` takes ripgrep's type names (ts, js, py, rust, go, java, md, json, …); to filter by extension, use \`glob\` instead, e.g. "*.tsx".`;
    }
    return message;
};

const execute = async (rawArgs: unknown, ctx: ToolContext): Promise<ToolResult<string>> => {
    const v = validateArgs<GrepArgs>(rawArgs, GrepTool.schema);
    if (!v.ok) return v;
    const args = v.value;
    const { pattern, output_mode = "content", head_limit, offset } = args;
    const root = resolve(
        args.path === undefined
            ? ctx.cwd
            : isAbsolute(args.path)
              ? args.path
              : resolve(ctx.cwd, args.path),
    );

    // rg refuses \n outside multiline mode and names its own -U flag, and the
    // line-based fallback would quietly match nothing.
    if (!args.multiline && /(^|[^\\])(\\\\)*\\n/.test(pattern)) {
        return {
            ok: false,
            error: "The pattern contains \\n, which can only match across lines: pass multiline: true.",
        };
    }

    try {
        await stat(root);
    } catch {
        return { ok: false, error: await notFoundMessage(root, ctx.cwd) };
    }

    const base: SearchOpts = {
        pattern,
        root,
        mode: output_mode,
        type: args.type,
        glob: args.glob,
        case_insensitive: args.case_insensitive,
        multiline: args.multiline,
    };

    let stdout: string;
    try {
        stdout = displayPaths(await search(base, ctx), root, ctx.cwd).replace(/\n+$/, "");
    } catch (e) {
        return { ok: false, error: explainError(e instanceof Error ? e.message : String(e)) };
    }

    if (stdout.trim().length === 0) {
        const filters = [
            args.type ? `type ${args.type}` : "",
            args.glob ? `glob ${args.glob}` : "",
            args.case_insensitive ? "case-insensitive" : "",
        ].filter(Boolean);
        const shownRoot = prettyPath(root, ctx.cwd);
        const where = `${shownRoot === "." ? "the working directory" : shownRoot}${filters.length > 0 ? ` (${filters.join(", ")})` : ""}`;
        const hints = await nearMisses(base, args, ctx);
        return {
            ok: true,
            value: [
                '<grep exit_code="1">',
                `No matches for ${quoteCode(pattern)} in ${where}.`,
                ...hints,
            ].join("\n"),
        };
    }

    const total = splitLines(stdout).length;
    if ((offset ?? 0) >= total && (offset ?? 0) > 0) {
        return {
            ok: false,
            error: `offset ${offset} is past the end: the search has ${total} ${total === 1 ? "line" : "lines"} of output.`,
        };
    }

    const output = truncate(pageLines(stdout, offset, head_limit));
    return { ok: true, value: `<grep exit_code="0">\n${output}` };
};

export const GrepTool: Tool = {
    name: "Grep",
    description:
        "Search file contents using ripgrep (falls back to a built-in scanner when `rg` is not installed). " +
        "`pattern` is a regex. Modes: content (`path:line:text`, default), " +
        "files_with_matches (paths only), count (matches per file). Paths come back like Glob's: relative " +
        "to the working directory inside it, `~/` under home. Supports type/glob filters, " +
        "`case_insensitive` (rg -i), and `multiline` for patterns that span lines (needs ripgrep). " +
        "`head_limit` and `offset` page through long output by line. A search that finds nothing says so " +
        "and shows near misses: the pattern's longest identifier alone, the pattern without case or without " +
        "the filters.",
    annotations: { readOnlyHint: true },
    schema: {
        type: "object",
        required: ["pattern"],
        properties: {
            pattern: { type: "string" },
            path: { type: "string" },
            output_mode: {
                type: "string",
                enum: ["content", "files_with_matches", "count"],
            },
            type: { type: "string" },
            glob: { type: "string" },
            case_insensitive: { type: "boolean" },
            multiline: { type: "boolean" },
            head_limit: { type: "integer", description: "Return at most this many lines." },
            offset: { type: "integer", description: "Skip this many lines first (paging)." },
        },
    },
    execute,
};
