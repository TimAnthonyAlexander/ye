import { dirname, join, relative, sep } from "node:path";
import { GLOBAL_MEMORY_DIR, GLOBAL_MEMORY_FILE, getProjectMemoryDir } from "../storage/paths.ts";

export interface MemoryStore {
    readonly dir: string;
    readonly indexPath: string;
}

export const memoryStore = (global: boolean, projectId: string): MemoryStore => {
    if (global) return { dir: GLOBAL_MEMORY_DIR, indexPath: GLOBAL_MEMORY_FILE };
    const dir = getProjectMemoryDir(projectId);
    return { dir, indexPath: join(dir, "MEMORY.md") };
};

// The global index sits one level above its files, so its links carry the
// directory (`memory/x.md`); a project index links the bare filename.
export const indexLink = (store: MemoryStore, filename: string): string =>
    relative(dirname(store.indexPath), join(store.dir, filename)).split(sep).join("/");
