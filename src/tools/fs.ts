import {
    chmod,
    lstat,
    readlink,
    realpath,
    rename,
    stat,
    unlink,
    writeFile,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { ReadShown, TurnState } from "./types.ts";

interface AtomicWriteOptions {
    // Copy the existing file's permission bits onto the new content.
    // Skip on brand-new files — the existing path is stat'd, so it must exist.
    readonly preserveMode?: boolean;
}

const MAX_LINKS = 40;

// The file a write lands on. A symlink is followed: renaming onto the link
// itself replaced it with a plain file, which broke a CLAUDE.md -> YE.md link
// the first time the notes were edited. realpath fails on a link whose target
// is missing, so the chain is then walked by hand, and a loop is refused
// rather than replaced.
const writeTarget = async (given: string): Promise<string> => {
    const real = await realpath(given).catch(() => null);
    if (real !== null) return real;
    let path = given;
    for (let i = 0; i < MAX_LINKS; i++) {
        const info = await lstat(path).catch(() => null);
        if (info === null || !info.isSymbolicLink()) return path;
        path = resolve(dirname(path), await readlink(path));
    }
    throw new Error(`${given} is a symlink loop`);
};

// Write to a temp file in the same directory, then rename, so a crash never
// leaves a half-written file. The temp file is created with the target's mode,
// so a 0600 file is never readable by others in between. A hard-linked file,
// or one the rename cannot replace (a bind mount, a file locked on Windows),
// is written in place, as a rename would break the link or fail.
export const atomicWrite = async (
    given: string,
    content: string,
    opts: AtomicWriteOptions = {},
): Promise<void> => {
    const path = await writeTarget(given);
    const existing = opts.preserveMode ? await stat(path).catch(() => null) : null;
    if (existing !== null && existing.nlink > 1) {
        await writeFile(path, content);
        return;
    }
    const mode = existing === null ? undefined : existing.mode & 0o777;
    const tmp = `${path}.ye-${crypto.randomUUID()}.tmp`;
    try {
        await writeFile(tmp, content, mode === undefined ? {} : { mode });
        if (mode !== undefined) await chmod(tmp, mode);
        await rename(tmp, path);
    } catch (err) {
        await unlink(tmp).catch(() => {});
        if (existing === null) throw err;
        await writeFile(path, content);
    }
};

// Stable string fingerprint of a file's contents. Used by the turn-local
// read-before-edit invariant to detect drift between Read and Edit/Write.
export const hashContent = (content: string): string => Bun.hash(content).toString();

// Past this a file keeps only its hash: a diff of it would be too long to show.
const MAX_TRACKED_CHARS = 1_000_000;

// Records what the model now knows a file to contain, after a Read, Edit, Write
// or formatter run. The stat lets the start of a turn skip unchanged files
// without reading them.
export const recordFile = async (
    turnState: TurnState,
    path: string,
    content: string,
    shown?: ReadShown,
): Promise<void> => {
    const s = await stat(path).catch(() => null);
    turnState.readFiles.set(path, {
        hash: hashContent(content),
        ...(content.length <= MAX_TRACKED_CHARS ? { content } : {}),
        ...(s === null ? {} : { mtimeMs: s.mtimeMs, size: s.size }),
        ...(shown === undefined ? {} : { shown }),
    });
};
