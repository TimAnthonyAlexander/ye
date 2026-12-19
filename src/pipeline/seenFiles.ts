import type { SessionHandle } from "../storage/index.ts";
import { FILES_SEEN_EVENT, type SeenFile } from "../storage/seenFiles.ts";
import { hashContent, recordFile } from "../tools/fs.ts";
import type { SessionState } from "./state.ts";

// Appends what changed in turnState.readFiles since the last call: one small
// event per turn that touched a file, none otherwise. Content is not written;
// a resume reads the file back and keeps it only if its hash still matches.
export const saveSeenFiles = async (state: SessionState, session: SessionHandle): Promise<void> => {
    const saved = (state.savedSeenFiles ??= new Map());
    const { readFiles } = state.turnState;
    const files: SeenFile[] = [];
    for (const [path, entry] of readFiles) {
        if (saved.get(path) === entry.hash) continue;
        files.push({
            path,
            hash: entry.hash,
            ...(entry.mtimeMs === undefined ? {} : { mtimeMs: entry.mtimeMs }),
            ...(entry.size === undefined ? {} : { size: entry.size }),
        });
    }
    const removed = [...saved.keys()].filter((path) => !readFiles.has(path));
    if (files.length === 0 && removed.length === 0) return;
    await session.appendEvent({
        type: FILES_SEEN_EVENT,
        files,
        ...(removed.length > 0 ? { removed } : {}),
    });
    for (const f of files) saved.set(f.path, f.hash);
    for (const path of removed) saved.delete(path);
};

// Rebuilds turnState.readFiles for a resumed session. A file still as the model
// last saw it is fully restored, so it can be edited at once. One that changed
// meanwhile keeps only its old fingerprint: the first turn's changed-file note
// then tells the model to read it again, and a deleted one that it is gone.
export const restoreSeenFiles = async (
    state: SessionState,
    seen: readonly SeenFile[],
): Promise<void> => {
    const { readFiles } = state.turnState;
    readFiles.clear();
    for (const file of seen) {
        const text = await Bun.file(file.path)
            .text()
            .catch(() => null);
        if (text !== null && hashContent(text) === file.hash) {
            await recordFile(state.turnState, file.path, text);
            continue;
        }
        readFiles.set(file.path, {
            hash: file.hash,
            ...(file.mtimeMs === undefined ? {} : { mtimeMs: file.mtimeMs }),
            ...(file.size === undefined ? {} : { size: file.size }),
        });
    }
    state.savedSeenFiles = new Map(seen.map((f) => [f.path, f.hash]));
};
