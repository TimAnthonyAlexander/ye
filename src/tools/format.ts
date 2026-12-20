import { basename, isAbsolute, relative } from "node:path";
import { resolveFormat } from "../config/detect.ts";
import { killGroupHard } from "./bash/kill.ts";
import { recordFile } from "./fs.ts";
import type { ToolContext } from "./types.ts";

const DEFAULT_TIMEOUT_MS = 10_000;
const STDERR_CAP = 800;
const STDERR_LINES = 8;

let timeoutMs = DEFAULT_TIMEOUT_MS;

export const _setFormatTimeoutMs = (ms: number): void => {
    timeoutMs = ms;
};

export const _resetFormatTimeoutMs = (): void => {
    timeoutMs = DEFAULT_TIMEOUT_MS;
};

export interface FormatOutcome {
    // Post-format file contents when the formatter rewrote the file; null when
    // no formatter ran or the file came back byte-identical.
    readonly content: string | null;
    // Single-line note for the tool result. Never an error — see runFormatter.
    readonly note: string | null;
}

const NOTHING: FormatOutcome = { content: null, note: null };

// Mirrors the Bash tool's shell selection: Bun's `sh` does not exist on
// Windows, so the comspec runs the template there.
const shellCommand = (command: string): readonly string[] => {
    if (process.platform === "win32") {
        const comspec = process.env.ComSpec ?? "cmd.exe";
        return [comspec, "/d", "/s", "/c", command];
    }
    return ["sh", "-c", command];
};

const quote = (path: string): string =>
    process.platform === "win32" ? `"${path}"` : `'${path.split("'").join("'\\''")}'`;

const selectTemplate = (
    formatters: Readonly<Record<string, string>>,
    path: string,
): string | null => {
    const name = basename(path);
    for (const [pattern, command] of Object.entries(formatters)) {
        if (new Bun.Glob(pattern).match(name)) return command;
    }
    return null;
};

const buildCommand = (template: string, path: string): string => {
    const quoted = quote(path);
    // split/join rather than replaceAll: `$&`-style sequences in the path would
    // otherwise be read as replacement patterns.
    return template.includes("$FILE")
        ? template.split("$FILE").join(quoted)
        : `${template} ${quoted}`;
};

// The first lines of the formatter's complaint, line breaks kept: a syntax
// error's code frame flattened onto one line could not be read.
const excerpt = (text: string): string => {
    const lines = text
        .replace(/\x1b\[[0-9;]*m/g, "")
        .split("\n")
        .map((l) => l.trimEnd())
        .filter((l) => l.trim().length > 0);
    const kept = lines.slice(0, STDERR_LINES).join("\n");
    const cut = kept.length > STDERR_CAP ? `${kept.slice(0, STDERR_CAP)}…` : kept;
    return lines.length > STDERR_LINES ? `${cut}\n…` : cut;
};

const failureNote = (timedOut: boolean, exitCode: number, stderr: string): string | null => {
    if (timedOut) {
        return `formatter timed out after ${timeoutMs}ms and was stopped; it may have changed the file part way, so Read it before editing it again`;
    }
    if (exitCode === 0) return null;
    const detail = excerpt(stderr);
    const suffix = detail === "" ? "" : `:\n${detail}`;
    return `formatter exited ${exitCode}; the file is written but left unformatted${suffix}`;
};

// The project's formatter is for the project's files. Run on ~/.ye/config.json
// or a scratch file in /tmp it reformatted them by rules they were never under.
const insideProject = (path: string, root: string): boolean => {
    const rel = relative(root, path);
    return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
};

// Runs the configured formatter for a file that was just written.
//
// A formatter must NEVER turn a successful Edit/Write into a failure. The
// content is already on disk, so reporting a non-zero formatter exit as a
// failed tool call tells the model its change did not land; it then retries the
// same edit and duplicates the work. Formatter trouble is a note, never an
// error.
export const runFormatter = async (
    path: string,
    written: string,
    ctx: ToolContext,
): Promise<FormatOutcome> => {
    const cfg = resolveFormat(ctx.config, ctx.cwd).value;
    if (cfg.enabled !== true || cfg.formatters === undefined) return NOTHING;
    if (!insideProject(path, ctx.cwd)) return NOTHING;
    const template = selectTemplate(cfg.formatters, path);
    if (template === null) return NOTHING;

    const proc = Bun.spawn({
        cmd: [...shellCommand(buildCommand(template, path))],
        cwd: ctx.cwd,
        stdout: "pipe",
        stderr: "pipe",
        detached: process.platform !== "win32",
    });

    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        killGroupHard(proc);
    }, timeoutMs);

    const [, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
    ]);
    const exitCode = await proc.exited;
    clearTimeout(timer);

    const note = failureNote(timedOut, exitCode, stderr);
    // A formatter stopped mid-write may have left anything; the stale record
    // makes the next Edit refuse until the file is read again.
    if (timedOut) return { content: null, note };

    const file = Bun.file(path);
    if (!(await file.exists())) return { content: null, note };
    const after = await file.text();
    if (after === written) return { content: null, note };

    // A formatter that rewrites the file stales the hash Edit/Write just
    // recorded. Without this refresh the model's next Edit to the same path is
    // rejected as external drift.
    await recordFile(ctx.turnState, path, after);
    return { content: after, note };
};
