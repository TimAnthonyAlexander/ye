import { systemNote } from "./systemNote.ts";

const KEYWORD = /(?<![\w/.-])ultrathink(?![\w/-]|\.\w)/gi;

// Where the keyword counts, as [start, end) offsets into the prompt: a word the
// user typed into the request, not one inside a code span or double quotes
// (talking about the keyword), and never in a slash or shell command. Single
// quotes are left alone: they are apostrophes far more often.
export const ultrathinkSpans = (prompt: string): readonly (readonly [number, number])[] => {
    const lead = prompt.trimStart();
    if (lead.startsWith("/") || lead.startsWith("!")) return [];
    // Blanked rather than removed, so offsets still point into the prompt.
    const blank = (m: string): string => " ".repeat(m.length);
    const bare = prompt.replace(/`[^`]*`/g, blank).replace(/"[^"]*"/g, blank);
    return [...bare.matchAll(KEYWORD)].map((m) => [m.index, m.index + m[0].length] as const);
};

export const hasUltrathink = (prompt: string): boolean => ultrathinkSpans(prompt).length > 0;

export const ULTRATHINK_NOTE = systemNote(
    "The user asked you to ultrathink about this request. Reason it through thoroughly before you act or answer: check your assumptions against the code, weigh the alternatives, and verify the details. This chain runs at raised reasoning effort.",
);
