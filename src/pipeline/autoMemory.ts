import type { Config } from "../config/index.ts";
import { ensureSelectedMemory, readAllMemoryIndices } from "../memory/index.ts";
import { recalledMemoryNote } from "../memory/render.ts";
import { isLocalProvider, smallModelFor, type Message, type Provider } from "../providers/index.ts";
import type { SessionHandle } from "../storage/index.ts";
import {
    loadPickedMemory,
    memorySelectedEvent,
    type RecordedMemory,
} from "../storage/memoryPick.ts";
import { addNote } from "./notes.ts";
import type { SessionState } from "./state.ts";
import { stripNotes, systemNote } from "./systemNote.ts";

// The user is waiting for the reply; the pick normally takes about 0.6s.
const RECALL_TIMEOUT_MS = 3000;
// The prompt may carry whole @-mentioned files; what was typed comes first.
const MAX_QUERY_CHARS = 4000;

const lastUserText = (history: readonly Message[]): string => {
    for (let i = history.length - 1; i >= 0; i--) {
        const m = history[i];
        if (m?.role !== "user" || typeof m.content !== "string") continue;
        const text = stripNotes(m.content);
        if (text.length > 0) return text;
    }
    return "";
};

// Read off the conversation rather than tracked: a memory that compaction or
// /rewind took out of it can be loaded again.
const isInContext = (state: SessionState, path: string): boolean =>
    state.selectedMemory?.some((m) => m.path === path) === true ||
    state.history.some((m) => typeof m.content === "string" && m.content.includes(path));

export interface AutoMemoryInput {
    readonly state: SessionState;
    readonly session: SessionHandle;
    readonly provider: Provider;
    readonly config: Config;
    readonly signal: AbortSignal;
    // What the user typed since the last turn, if anything.
    readonly userText?: string;
}

// The first message of a session fixes the memory list and the first pick,
// both in the system prompt. Later messages pick again, and those files go
// into the conversation: a changed system prompt would drop the prompt cache.
export const loadAutoMemory = async (input: AutoMemoryInput): Promise<void> => {
    const { state, session, provider, config, signal } = input;
    const pick = { projectId: state.projectId, sessionId: state.sessionId, provider, config };

    if (state.selectedMemory === null) {
        const query = input.userText ?? lastUserText(state.history);
        if (query.length === 0) return;
        const indices = await readAllMemoryIndices(state.projectId);
        state.selectedMemory = await ensureSelectedMemory({
            ...pick,
            query: query.slice(0, MAX_QUERY_CHARS),
            indices,
            signal,
        });
        state.memoryIndex = indices;
        await session.appendEvent(memorySelectedEvent(state.selectedMemory, indices));
        return;
    }

    if (!input.userText || state.memoryIndex === undefined) return;
    // A local server has one slot, and this call would push the conversation
    // out of its cache. Without a small model it would run on the main one.
    const model = state.activeModel ?? config.defaultModel.model;
    if (isLocalProvider(provider.id) || smallModelFor(provider.id, model) === null) return;

    const indices = (await readAllMemoryIndices(state.projectId)).filter(
        (entry) => !isInContext(state, entry.path),
    );
    const recalled = await ensureSelectedMemory({
        ...pick,
        query: input.userText.slice(0, MAX_QUERY_CHARS),
        indices,
        signal: AbortSignal.any([signal, AbortSignal.timeout(RECALL_TIMEOUT_MS)]),
    });
    if (recalled.length > 0) {
        await addNote(state, session, systemNote(recalledMemoryNote(recalled)));
    }
};

// A resumed session keeps its own list and pick, and with them the system
// prompt its cache was written with. One that recorded none picks on its next
// prompt.
export const restoreAutoMemory = async (
    state: SessionState,
    recorded: RecordedMemory | null,
): Promise<void> => {
    state.selectedMemory = recorded === null ? null : await loadPickedMemory(recorded.picks);
    state.memoryIndex = recorded?.index;
};
