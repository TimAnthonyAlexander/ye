import type { SessionHandle } from "../storage/index.ts";
import { NOTE_EVENT } from "../storage/notes.ts";
import type { SessionState } from "./state.ts";

export const addNote = async (
    state: SessionState,
    session: SessionHandle,
    content: string,
): Promise<void> => {
    state.history.push({ role: "user", content });
    await session.appendEvent({ type: NOTE_EVENT, content });
};
