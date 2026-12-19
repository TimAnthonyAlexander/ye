import { stripNotes } from "../pipeline/systemNote.ts";
import type { Message } from "../providers/types.ts";

export const MAX_SUGGESTION_CHARS = 72;
// Room for the <next> tags and a 12-word line in a language that tokenises
// worse than English.
export const MAX_SUGGESTION_TOKENS = 48;
export const MIN_ASSISTANT_REPLIES = 2;

const MAX_TRANSCRIPT_CHARS = 6000;
const MAX_MESSAGE_CHARS = 1500;
const MAX_TRANSCRIPT_MESSAGES = 12;

export const SUGGESTION_PROMPT = `You predict the next message the user will type into Ye, a coding agent in their terminal. You are not the assistant, and you do not reply to anyone.

Read the conversation. Predict what the USER would type next, not what you think they should do. The test: would they think "I was just about to type that"?

Examples:
The user asked to fix a bug and run the tests, and the bug is fixed → run the tests
The assistant asks whether to go ahead → yes
The assistant offers options → the one this user would most likely pick
The task is done and the follow-up is obvious → commit this
After an error, a misunderstanding, or a question only the user can answer → nothing

Never suggest questions, praise or thanks, anything in the assistant's voice, ideas the user did not ask about, or more than one sentence.

Write in the user's language and style, at most 12 words.

Answer with the suggestion inside <next></next> and nothing else. When the next message is not obvious, answer <next></next>.`;

// Model output lands in a terminal, so ESC/BEL/C0/C1 have to go the same way
// sanitizeTitle strips them. Pattern built via RegExp so the source carries no
// raw control bytes.
const CONTROL_CHARS = new RegExp(
    "[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f]",
    "g",
);
const LIST_MARKER = /^(?:[-*>]|\d+[.)])\s+/;
const QUOTE_TRIM = /^["'`“”‘’]+|["'`“”‘’]+$/g;

// Truncation has no ellipsis: an accepted suggestion becomes editable buffer
// text, and a "…" would be typed into the prompt the user then sends.
const capLength = (s: string): string => {
    if (s.length <= MAX_SUGGESTION_CHARS) return s;
    const cut = s.slice(0, MAX_SUGGESTION_CHARS);
    const lastSpace = cut.lastIndexOf(" ");
    return (lastSpace > MAX_SUGGESTION_CHARS / 2 ? cut.slice(0, lastSpace) : cut).trimEnd();
};

// Only the text inside <next>…</next> counts. A model with nothing to suggest
// tends to explain that instead of staying silent, in whatever language it
// likes; outside the tag that commentary is simply never read. A reply cut off
// before the closing tag is dropped rather than shown half-written.
const NEXT_TAG = /<next>([\s\S]*?)<\/next>/i;

export const sanitizeSuggestion = (raw: string): string | null => {
    const inner = NEXT_TAG.exec(raw)?.[1];
    if (inner === undefined) return null;
    const firstLine = inner
        .replace(/\r/g, "\n")
        .split("\n")
        .map((line) => line.replace(CONTROL_CHARS, "").replace(/\s+/g, " ").trim())
        .find((line) => line.length > 0);
    if (firstLine === undefined) return null;
    const cleaned = capLength(
        firstLine.replace(LIST_MARKER, "").replace(QUOTE_TRIM, "").trim(),
    ).trim();
    return cleaned.length > 0 ? cleaned : null;
};

// Git status, background notices and @-mentioned file contents ride on user
// messages, but the user never typed them.
const MENTIONED_FILES = /<mentioned-files>[\s\S]*?<\/mentioned-files>/g;
const TRANSCRIPT_TAGS = /<\/?(?:conversation|next)>/gi;

const spokenText = (msg: Message): string | null => {
    if (msg.role !== "user" && msg.role !== "assistant") return null;
    if (typeof msg.content !== "string") return null;
    const text = stripNotes(msg.content.replace(MENTIONED_FILES, ""));
    return text.length > 0 ? text : null;
};

export const countAssistantReplies = (history: readonly Message[]): number =>
    history.filter((msg) => msg.role === "assistant" && spokenText(msg) !== null).length;

// A user message reads from its start, a reply from its end, where the
// question to the user usually sits.
const clip = (text: string, role: Message["role"]): string => {
    if (text.length <= MAX_MESSAGE_CHARS) return text;
    return role === "user"
        ? `${text.slice(0, MAX_MESSAGE_CHARS)}…`
        : `…${text.slice(text.length - MAX_MESSAGE_CHARS)}`;
};

export const buildTranscript = (history: readonly Message[]): string => {
    const lines: string[] = [];
    let used = 0;
    for (let i = history.length - 1; i >= 0 && lines.length < MAX_TRANSCRIPT_MESSAGES; i--) {
        const msg = history[i];
        if (!msg) continue;
        const text = spokenText(msg);
        if (text === null) continue;
        const speaker = msg.role === "user" ? "USER" : "ASSISTANT";
        const line = `${speaker}: ${clip(text, msg.role).replace(TRANSCRIPT_TAGS, "")}`;
        if (lines.length > 0 && used + line.length > MAX_TRANSCRIPT_CHARS) break;
        lines.push(line);
        used += line.length;
    }
    return lines.reverse().join("\n\n");
};

export const buildSuggestionMessages = (history: readonly Message[]): readonly Message[] => [
    { role: "system", content: SUGGESTION_PROMPT },
    {
        role: "user",
        content: `<conversation>\n${buildTranscript(history)}\n</conversation>\n\nPredict the user's next message. Answer only with the <next></next> tags.`,
    },
];

export interface SuggestionGate {
    readonly enabled: boolean;
    readonly chainFailed: boolean;
    readonly streaming: boolean;
    readonly showing: boolean;
    readonly planMode: boolean;
    readonly assistantReplies: number;
}

export const shouldGenerateSuggestion = (gate: SuggestionGate): boolean =>
    gate.enabled &&
    !gate.chainFailed &&
    !gate.streaming &&
    !gate.showing &&
    !gate.planMode &&
    gate.assistantReplies >= MIN_ASSISTANT_REPLIES;

export interface SuggestionVisibility {
    readonly suggestion: string | null;
    readonly buffer: string;
    readonly mentionOpen: boolean;
    readonly searching: boolean;
    readonly disabled: boolean;
}

// A suggestion only exists as ghost text in an otherwise idle, empty input.
// A non-empty buffer also covers the slash picker, which never opens without
// a leading "/" in the buffer.
export const visibleSuggestion = (v: SuggestionVisibility): string | null => {
    if (v.suggestion === null || v.suggestion.length === 0) return null;
    if (v.buffer.length > 0 || v.mentionOpen || v.searching || v.disabled) return null;
    return v.suggestion;
};

export interface SuggestionState {
    readonly text: string | null;
}

export type SuggestionEvent =
    | { readonly type: "show"; readonly text: string }
    | { readonly type: "accept" }
    | { readonly type: "dismiss" }
    | { readonly type: "send" };

export const NO_SUGGESTION: SuggestionState = { text: null };

export const reduceSuggestion = (
    state: SuggestionState,
    event: SuggestionEvent,
): SuggestionState => {
    switch (event.type) {
        case "show":
            // A late arrival never replaces what the user is already looking at.
            return state.text === null ? { text: event.text } : state;
        case "accept":
        case "dismiss":
        case "send":
            return state.text === null ? state : NO_SUGGESTION;
    }
};
