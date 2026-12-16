import { isAbsolute, join } from "node:path";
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

const OUTPUT_CAP = 32_000;

const truncate = (text: string): string =>
    text.length > OUTPUT_CAP
        ? `${text.slice(0, OUTPUT_CAP)}\n…(truncated, ${text.length - OUTPUT_CAP} more chars)`
        : text;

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
    const lines = stdout.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    const start = Math.max(0, offset ?? 0);
    const end = headLimit !== undefined && headLimit > 0 ? start + headLimit : lines.length;
    const page = lines.slice(start, end);
    const rest = lines.length - Math.min(end, lines.length);
    const tail = rest > 0 ? [`… ${rest} more lines (pass offset: ${end} for the next page)`] : [];
    return [...page, ...tail].join("\n");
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

const runRipgrep = async (
    opts: GrepArgs & { readonly path: string; readonly mode: GrepMode },
    ctx: ToolContext,
): Promise<{ stdout: string; exitCode: number }> => {
    const argv = ["rg", "--no-heading", "--color", "never", ...flagsForMode(opts.mode)];
    if (opts.type) argv.push("-t", opts.type);
    if (opts.glob) argv.push("-g", opts.glob);
    if (opts.case_insensitive) argv.push("-i");
    if (opts.multiline) argv.push("-U", "--multiline-dotall");
    argv.push(opts.pattern, opts.path);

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
    return { stdout, exitCode };
};

const execute = async (rawArgs: unknown, ctx: ToolContext): Promise<ToolResult<string>> => {
    const v = validateArgs<GrepArgs>(rawArgs, GrepTool.schema);
    if (!v.ok) return v;
    const {
        pattern,
        path = ctx.cwd,
        output_mode = "content",
        type,
        glob,
        case_insensitive,
        multiline,
        head_limit,
        offset,
    } = v.value;

    let stdout: string;
    let exitCode: number;
    try {
        ({ stdout, exitCode } = await runRipgrep(
            { pattern, path, mode: output_mode, type, glob, case_insensitive, multiline },
            ctx,
        ));
    } catch (e) {
        if (!isMissingRipgrep(e)) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
        const root = isAbsolute(path) ? path : join(ctx.cwd, path);
        try {
            stdout = await grepFallback({
                pattern,
                root,
                mode: output_mode,
                type,
                glob,
                case_insensitive,
                multiline,
                signal: ctx.signal,
            });
        } catch (fe) {
            return { ok: false, error: fe instanceof Error ? fe.message : String(fe) };
        }
        // Mirror ripgrep's exit semantics: 0 = matched, 1 = no match.
        exitCode = stdout.length > 0 ? 0 : 1;
    }

    const output = truncate(pageLines(stdout, offset, head_limit));
    const header = `<grep exit_code="${exitCode}">`;
    return { ok: true, value: output.length > 0 ? `${header}\n${output}` : header };
};

export const GrepTool: Tool = {
    name: "Grep",
    description:
        "Search file contents using ripgrep (falls back to a built-in scanner when `rg` is not installed). " +
        "Modes: content (matching lines, default), " +
        "files_with_matches (paths only), count (matches per file). Supports type/glob filters, " +
        "`case_insensitive` (rg -i), and `multiline` for patterns that span lines (needs ripgrep). " +
        "`head_limit` and `offset` page through long output by line.",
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
