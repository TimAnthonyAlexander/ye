import { readFile } from "node:fs/promises";
import type { MemoryEntry } from "../memory/memoryIndex.ts";

// The memory list a session began with and the files its first prompt picked.
// Both go into the system prompt, so a resume that read or picked them again
// sent a different system prompt and rewrote the whole prompt cache.
export const MEMORY_SELECTED_EVENT = "memory.selected";

export interface MemoryPick {
    readonly path: string;
    readonly title: string;
}

export interface PickedMemory extends MemoryPick {
    readonly content: string;
}

export interface RecordedMemory {
    readonly picks: readonly MemoryPick[];
    readonly index: readonly MemoryEntry[];
}

export const memorySelectedEvent = (
    picked: readonly MemoryPick[],
    index: readonly MemoryEntry[],
): {
    readonly type: string;
    readonly entries: readonly MemoryPick[];
    readonly index: readonly MemoryEntry[];
} => ({
    type: MEMORY_SELECTED_EVENT,
    entries: picked.map(({ path, title }) => ({ path, title })),
    index,
});

const records = (raw: unknown): readonly Record<string, unknown>[] =>
    Array.isArray(raw) ? raw.filter((r) => typeof r === "object" && r !== null) : [];

// Null for a session recorded before the list was: it picks again.
export const parseMemorySelected = (evt: Record<string, unknown>): RecordedMemory | null => {
    if (!Array.isArray(evt.index)) return null;
    const picks: MemoryPick[] = [];
    for (const { path, title } of records(evt.entries)) {
        if (typeof path === "string" && typeof title === "string") picks.push({ path, title });
    }
    const index: MemoryEntry[] = [];
    for (const { path, title, hook } of records(evt.index)) {
        if (typeof path === "string" && typeof title === "string" && typeof hook === "string") {
            index.push({ path, title, hook });
        }
    }
    return { picks, index };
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
