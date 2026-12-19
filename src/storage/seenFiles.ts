// What the model had seen of each file when the session was last written, so
// a resume can tell which files it may still edit without reading them again.
export const FILES_SEEN_EVENT = "files.seen";

export interface SeenFile {
    readonly path: string;
    readonly hash: string;
    readonly mtimeMs?: number;
    readonly size?: number;
}

const asSeenFile = (raw: unknown): SeenFile | null => {
    if (typeof raw !== "object" || raw === null) return null;
    const { path, hash, mtimeMs, size } = raw as Record<string, unknown>;
    if (typeof path !== "string" || typeof hash !== "string") return null;
    return {
        path,
        hash,
        ...(typeof mtimeMs === "number" ? { mtimeMs } : {}),
        ...(typeof size === "number" ? { size } : {}),
    };
};

// Folds one files.seen event into the running map, as replay does.
export const applySeenFilesEvent = (
    seen: Map<string, SeenFile>,
    evt: Record<string, unknown>,
): void => {
    for (const path of Array.isArray(evt.removed) ? evt.removed : []) {
        if (typeof path === "string") seen.delete(path);
    }
    for (const raw of Array.isArray(evt.files) ? evt.files : []) {
        const file = asSeenFile(raw);
        if (file !== null) seen.set(file.path, file);
    }
};
