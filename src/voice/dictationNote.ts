export const DICTATION_NOTE =
    "<system-note>The user dictated this message with speech-to-text. Expect misheard words, homophones, garbled names, missing or odd punctuation and filler words. Read it for the most likely intent, not the literal wording. A name that looks wrong (a file, function, command, ticket key or tool) is probably a real one misheard: check it against the codebase or your tools before asking about it. Where a misreading would change what gets edited, deleted, run, sent or deployed, ask instead of guessing. The user may be away from the keyboard and can only answer by voice in the chat, so do not use AskUserQuestion for this message: write what you need from them in your reply and end the turn.</system-note>";

export const withDictationNote = (prompt: string): string => `${prompt}\n\n${DICTATION_NOTE}`;

// Matched by its opening words, so a note worded differently in an older
// session is still taken out of the replayed bubble.
const NOTE = /\n\n<system-note>The user dictated this message[\s\S]*?<\/system-note>/g;

export const stripDictationNote = (prompt: string): string => prompt.replace(NOTE, "");
