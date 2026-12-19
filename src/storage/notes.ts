// A note Ye added to the conversation for the model: git status, a background
// result, a subagent's summary, a verify failure. Each is recorded where it was
// added, so a resumed session gets them back in place. Unrecorded, a resume lost
// every background result the model had read, and its history no longer
// matched what was sent, so the prompt cache missed from the first note on.
export const NOTE_EVENT = "note";
