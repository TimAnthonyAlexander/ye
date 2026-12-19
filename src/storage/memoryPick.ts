import { readFile } from "node:fs/promises";

// Which memory files a session's first prompt picked. The pick goes into the
// system prompt, so a resume that picked again from a different prompt sent a
// different system prompt and rewrote the whole prompt cache.
export const MEMORY_SELECTED_EVENT = "memory.selected";

export interface MemoryPick {
    readonly path: string;
    readonly title: string;
}

export interface PickedMemory extends MemoryPick {
    readonly content: string;
}

export const memorySelectedEvent = (
    picked: readonly MemoryPick[],
): { readonly type: string; readonly entries: readonly MemoryPick[] } => ({
    type: MEMORY_SELECTED_EVENT,
    entries: picked.map(({ path, title }) => ({ path, title })),
});

export const parseMemorySelected = (evt: Record<string, unknown>): readonly MemoryPick[] => {
    const out: MemoryPick[] = [];
    for (const raw of Array.isArray(evt.entries) ? evt.entries : []) {
        if (typeof raw !== "object" || raw === null) continue;
        const { path, title } = raw as Record<string, unknown>;
        if (typeof path === "string" && typeof title === "string") out.push({ path, title });
    }
    return out;
};

// Read again rather than stored: a memory edited since is current, one deleted
// since is left out.
export const loadPickedMemory = async (
    picks: readonly MemoryPick[],
): Promise<readonly PickedMemory[]> => {
    const loaded = await Promise.all(
        picks.map(async (p) => {
            try {
                return { ...p, content: await readFile(p.path, "utf8") };
            } catch {
                return null;
            }
        }),
    );
    return loaded.filter((m): m is PickedMemory => m !== null);
};
