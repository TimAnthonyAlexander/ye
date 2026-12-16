const MAX_TITLE_CHARS = 60;
const MAX_TITLE_WORDS = 8;
const FALLBACK_WORDS = 6;

// Title text flows into an OSC payload (the terminal title bar), so ESC, BEL
// and every other C0/C1 control has to go before it reaches the terminal.
// Built via RegExp so the source stays free of raw control bytes.
const CONTROL_CHARS = new RegExp(
    "[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f]",
    "g",
);
const QUOTE_TRIM = /^["'`“”‘’]+|["'`“”‘’.]+$/g;
const TITLE_LABEL = /^(?:session\s+)?title\s*:\s*/i;
const HEADING = /^#+\s*/;
// Emphasis is stripped only as markdown would read it: wrapping the whole
// title, or asterisks hugging whole words. A blanket strip of `__` and `*`
// mangled `__init__` and `**/*.ts`, which are the subject, not decoration.
const WHOLE_EMPHASIS = /^(\*\*|__|\*|_)(\S(?:.*\S)?)\1$/;
const WORD_EMPHASIS = /(^|[\s([{"'“‘])(\*\*|\*)([^*\s](?:[^*]*[^*\s])?)\2(?=$|[\s)\]}.,:;"'”’])/g;
const CODE_SPAN = /`([^`]+)`/g;
const REPLY_OPENERS = new Set(["i", "i'm", "i’m", "hey", "hi", "sure", "hello"]);

const stripEmphasis = (s: string): string => {
    let out = s;
    for (let m = WHOLE_EMPHASIS.exec(out); m !== null; m = WHOLE_EMPHASIS.exec(out)) {
        // `*a* and *b*` starts and ends with a marker without being wrapped by one.
        if (m[2]!.includes(m[1]!)) break;
        out = m[2]!;
    }
    return out.replace(WORD_EMPHASIS, "$1$3").replace(CODE_SPAN, "$1");
};

const capChars = (s: string): string =>
    s.length > MAX_TITLE_CHARS ? `${s.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…` : s;

const firstLine = (raw: string): string =>
    raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0) ?? "";

export const sanitizeTitle = (raw: string): string => {
    const stripped = firstLine(raw)
        .replace(/\t/g, " ")
        .replace(CONTROL_CHARS, "")
        .replace(HEADING, "")
        .replace(/\s+/g, " ")
        .trim();
    const unlabelled = stripEmphasis(stripEmphasis(stripped).replace(TITLE_LABEL, ""))
        .replace(QUOTE_TRIM, "")
        .trim();
    return unlabelled.length === 0 ? "" : capChars(unlabelled);
};

// The title model sometimes answers the prompt instead of naming it ("Hey
// there! What are you working on?"). A title is a noun phrase: it neither asks,
// exclaims, nor opens like a conversational reply.
export const looksLikeReply = (title: string): boolean => {
    if (/[?!]/.test(title)) return true;
    const words = title.split(" ").filter((w) => w.length > 0);
    if (words.length > MAX_TITLE_WORDS) return true;
    if (/^as an\b/i.test(title)) return true;
    const opener = (words[0] ?? "").toLowerCase().replace(/[,.:;]+$/, "");
    return REPLY_OPENERS.has(opener);
};

export const fallbackTitle = (userPrompt: string): string => {
    const words = userPrompt
        .replace(CONTROL_CHARS, " ")
        .replace(/\s+/g, " ")
        .trim()
        .split(" ")
        .filter((w) => w.length > 0)
        .slice(0, FALLBACK_WORDS);
    let out = "";
    for (const w of words) {
        const next = out.length === 0 ? w : `${out} ${w}`;
        if (next.length > MAX_TITLE_CHARS) break;
        out = next;
    }
    if (out.length === 0 && words[0] !== undefined) out = capChars(words[0]);
    return out.length === 0 ? "" : out.charAt(0).toUpperCase() + out.slice(1);
};

// One rule for both ends: the generator stores what this returns, and the
// home list and resume picker run stored titles through it again, so a title
// persisted before the rule existed displays as if it had been cleaned then.
export const resolveTitle = (raw: string | null, userPrompt: string): string => {
    const cleaned = raw === null ? "" : sanitizeTitle(raw);
    if (cleaned.length > 0 && !looksLikeReply(cleaned)) return cleaned;
    return fallbackTitle(userPrompt);
};
