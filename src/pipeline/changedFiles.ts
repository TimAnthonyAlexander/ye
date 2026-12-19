import { stat } from "node:fs/promises";
import { sep } from "node:path";
import { lineOps, type LineOp } from "../diff/lineOps.ts";
import { HISTORY_FILE, PROJECTS_DIR, USAGE_FILE } from "../storage/paths.ts";
import { hashContent, recordFile } from "../tools/fs.ts";
import type { TurnState } from "../tools/types.ts";
import { prettyPath } from "../ui/path.ts";

// Files Ye appends to on every turn: its session transcripts, the prompt
// history and the usage log. A change to one is never news to the model, and
// reading one to look something up would otherwise cost a note the next turn.
export const appendedByYe = (path: string): boolean =>
    path === HISTORY_FILE ||
    path === USAGE_FILE ||
    (path.startsWith(`${PROJECTS_DIR}${sep}`) &&
        path.slice(PROJECTS_DIR.length + 1).split(sep)[1] === "sessions");

const CONTEXT_LINES = 2;
// Past this a diff is not worth reading over the file itself.
const MAX_DIFF_CHARS = 8000;

const linesOf = (text: string): string[] => {
    const lines = text.split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
    return lines;
};

// Changed lines with a little context, numbered as the file reads now. A
// removed line has no number in the new file, so it is marked `-` instead.
export const diffSnippet = (before: string, after: string): string => {
    const ops = lineOps(linesOf(before), linesOf(after));
    const near = new Array<boolean>(ops.length).fill(false);
    ops.forEach((op, i) => {
        if (op.type === "eq") return;
        const from = Math.max(0, i - CONTEXT_LINES);
        const to = Math.min(ops.length - 1, i + CONTEXT_LINES);
        for (let k = from; k <= to; k++) near[k] = true;
    });
    const out: string[] = [];
    let line = 0;
    let gap = false;
    ops.forEach((op: LineOp, i) => {
        if (op.type !== "del") line += 1;
        if (!near[i]) {
            gap = out.length > 0;
            return;
        }
        if (gap) out.push("…");
        gap = false;
        if (op.type === "del") out.push(`-\t${op.line}`);
        else if (op.type === "add") out.push(`${line}+\t${op.line}`);
        else out.push(`${line}\t${op.line}`);
    });
    return out.join("\n");
};

// Files read or written this session that changed on disk since: a user edit,
// a formatter, a branch switch, or the model's own Bash. The model is shown
// what changed and its record is updated, so its next Edit neither fails on
// drift nor needs a full re-Read. A change too large to show drops the record
// instead, so an Edit asks for that re-Read.
export const changedFilesNote = async (
    turnState: TurnState,
    projectRoot: string,
): Promise<string | null> => {
    const sections: string[] = [];
    let diffShown = false;
    for (const [path, entry] of turnState.readFiles) {
        if (appendedByYe(path)) continue;
        const display = prettyPath(path, projectRoot);
        const s = await stat(path).catch(() => null);
        if (s === null || !s.isFile()) {
            turnState.readFiles.delete(path);
            sections.push(`${display} no longer exists.`);
            continue;
        }
        if (s.mtimeMs === entry.mtimeMs && s.size === entry.size) continue;

        const text = await Bun.file(path)
            .text()
            .catch(() => null);
        if (text === null) continue;
        if (hashContent(text) === entry.hash) {
            turnState.readFiles.set(path, { ...entry, mtimeMs: s.mtimeMs, size: s.size });
            continue;
        }

        // Without stored content (a resumed session, an @-mention) there is
        // nothing to diff against.
        const diff = entry.content === undefined ? null : diffSnippet(entry.content, text);
        if (diff === null || diff.length > MAX_DIFF_CHARS) {
            turnState.readFiles.delete(path);
            const why = diff === null ? "" : ", too much to show here";
            sections.push(
                `${display} changed on disk since you last read it${why}. Read it again before editing it.`,
            );
            continue;
        }
        await recordFile(turnState, path, text);
        sections.push(`${display} changed on disk since you last read or wrote it:\n${diff}`);
        diffShown = true;
    }
    if (sections.length === 0) return null;
    const legend = diffShown
        ? " Diff lines are numbered as the file reads now, `+` marks an added line and `-` a removed one."
        : "";
    return (
        "<system-note>\n" +
        `Files changed outside your own Edit and Write calls (by the user, a formatter or a command). Keep these changes; do not undo them unless the user asks.${legend}\n\n` +
        `${sections.join("\n\n")}\n` +
        "</system-note>"
    );
};
