import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { prettyPath } from "../../ui/path.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";

interface GlobArgs {
    readonly pattern: string;
    readonly path?: string;
    readonly head_limit?: number;
    readonly offset?: number;
}

// The model frequently passes `~/.ye/...` or similar in path-style args. Shells
// expand these; raw path joins do not. Expand at the boundary so the tool
// behaves the way the model expects.
const expandTilde = (p: string): string => {
    if (p === "~") return homedir();
    if (p.startsWith("~/")) return join(homedir(), p.slice(2));
    return p;
};

// Claude Code's cap. A list past it is rarely read whole; the model narrows the
// pattern or pages instead.
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;

// Directories we never descend into. These are filesystem noise that would
// pollute results from $HOME and, on macOS, are a frequent EACCES source on
// SIP-protected subtrees (e.g. ~/Library/Group Containers).
const SKIP_DIRS: ReadonlySet<string> = new Set([
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    ".cache",
    ".npm",
    ".bun",
    ".Trash",
    "Library",
    "Applications",
    ".vscode-server",
    ".cursor-server",
]);

interface FileMatch {
    readonly path: string;
    readonly mtimeMs: number;
}

const collectMatches = async (root: string, glob: Bun.Glob): Promise<FileMatch[]> => {
    const matches: FileMatch[] = [];
    const stack: string[] = [root];
    while (stack.length > 0) {
        const dir = stack.pop()!;
        let entries: Dirent[];
        try {
            entries = await readdir(dir, { withFileTypes: true });
        } catch {
            // EACCES, EPERM, ENOENT, ENOTDIR — skip silently and continue.
            // Walking from $HOME often hits macOS-protected paths; those
            // shouldn't crash a code search.
            continue;
        }
        for (const ent of entries) {
            if (ent.isDirectory()) {
                if (SKIP_DIRS.has(ent.name)) continue;
                stack.push(join(dir, ent.name));
                continue;
            }
            if (!ent.isFile()) continue;
            const full = join(dir, ent.name);
            const rel = relative(root, full);
            if (!glob.match(rel)) continue;
            try {
                const s = await stat(full);
                matches.push({ path: full, mtimeMs: s.mtimeMs });
            } catch {
                // race or permissions — skip
            }
        }
    }
    return matches;
};

// One path per line, newest first. Paths are written the way the model would
// pass them on: relative inside the project, ~/ under home, absolute elsewhere.
// Absolute paths in JSON cost ~21 KB for 200 session files; Read, Edit and
// Grep resolve all three forms. Relative to the search root would be shorter
// still, but Read resolves relative paths against the working directory.
const execute = async (rawArgs: unknown, ctx: ToolContext): Promise<ToolResult<string>> => {
    const v = validateArgs<GlobArgs>(rawArgs, GlobTool.schema);
    if (!v.ok) return v;
    const { pattern, path, head_limit, offset } = v.value;

    const expandedPath = path ? expandTilde(path) : undefined;
    const root = expandedPath
        ? isAbsolute(expandedPath)
            ? expandedPath
            : join(ctx.cwd, expandedPath)
        : ctx.cwd;
    const glob = new Bun.Glob(pattern);

    const matches = await collectMatches(root, glob);
    if (matches.length === 0) return { ok: true, value: "No files found" };
    matches.sort((a, b) => b.mtimeMs - a.mtimeMs);

    const start = Math.max(0, offset ?? 0);
    const limit = Math.min(
        MAX_LIMIT,
        head_limit !== undefined && head_limit > 0 ? head_limit : DEFAULT_LIMIT,
    );
    const page = matches.slice(start, start + limit);
    if (page.length === 0) {
        return {
            ok: false,
            error: `offset ${start} is past the end: ${matches.length} files match.`,
        };
    }
    const lines = page.map((m) => prettyPath(m.path, ctx.cwd));
    const rest = matches.length - start - page.length;
    if (rest > 0) {
        lines.push(
            `… ${rest} more ${rest === 1 ? "file" : "files"} (pass offset: ${start + page.length} for the next page, or narrow the pattern or path)`,
        );
    }
    return { ok: true, value: lines.join("\n") };
};

export const GlobTool: Tool = {
    name: "Glob",
    description:
        "Match files by glob pattern (e.g. `**/*.ts`). Returns one path per line, most recently modified first, " +
        "so `head_limit: 1` gives the newest match. Paths are relative to the working directory inside it, " +
        "`~/`-prefixed under the home directory, absolute elsewhere; pass them to Read as they are. " +
        "At most 100 by default (`head_limit` up to 1000); a longer list ends with how many more there are " +
        "and the `offset` for the next page. Search root defaults to the working directory; pass `path` " +
        "to override (`~/...` works). The pattern is relative to the search root — an absolute path in " +
        "`pattern` will not match. Skips common noise (.git, node_modules, Library, .Trash, etc.).",
    annotations: { readOnlyHint: true },
    schema: {
        type: "object",
        required: ["pattern"],
        properties: {
            pattern: { type: "string" },
            path: { type: "string" },
            head_limit: {
                type: "integer",
                description: "Return at most this many paths (default 100, max 1000).",
            },
            offset: { type: "integer", description: "Skip this many paths first (paging)." },
        },
    },
    execute,
};
