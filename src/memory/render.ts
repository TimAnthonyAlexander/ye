import { basename, dirname } from "node:path";
import { prettyPath } from "../ui/path.ts";
import type { MemoryEntry } from "./memoryIndex.ts";
import type { MemoryFile } from "./select.ts";

// A list this long is hand-made or runaway; the newest lines are at the end.
export const MAX_LISTED_MEMORIES = 200;

const LIST_INTRO =
    "Everything saved for this user and this project, one line per memory, as the list stood when this session began. " +
    "Each line counts even when its file is not loaded: before you do something a line covers (a commit, a build, a test run, a message, a deploy), follow it, and Read its file when the line alone does not settle it. " +
    "When two lines disagree, the later one in its list wins. " +
    "Ye loads the files that fit each message the user sends: those for the first message are below, later ones arrive as notes.";

const renderFiles = (files: readonly MemoryFile[]): string =>
    files.map((f) => `----- ${f.title} (${f.path}) -----\n\n${f.content.trim()}`).join("\n\n");

export const renderMemoryList = (index: readonly MemoryEntry[]): string => {
    const byDir = new Map<string, string[]>();
    for (const entry of index.slice(-MAX_LISTED_MEMORIES)) {
        const dir = dirname(entry.path);
        const hook = entry.hook.length > 0 ? `: ${entry.hook}` : "";
        const line = `- ${entry.title} (${basename(entry.path)})${hook}`;
        byDir.set(dir, [...(byDir.get(dir) ?? []), line]);
    }
    return [...byDir]
        .map(([dir, lines]) => `In ${prettyPath(dir)}:\n${lines.join("\n")}`)
        .join("\n\n");
};

// The system prompt's memory block: the whole list, then the files picked for
// the session's first message.
export const buildMemoryBlock = (
    index: readonly MemoryEntry[],
    selected: readonly MemoryFile[],
): string | null => {
    const parts: string[] = [];
    if (index.length > 0) parts.push(`${LIST_INTRO}\n\n${renderMemoryList(index)}`);
    if (selected.length > 0) parts.push(renderFiles(selected));
    return parts.length === 0 ? null : `# Auto-memory\n\n${parts.join("\n\n")}`;
};

export const recalledMemoryNote = (files: readonly MemoryFile[]): string =>
    `Saved memories that may apply to the user's last message:\n\n${renderFiles(files)}`;
