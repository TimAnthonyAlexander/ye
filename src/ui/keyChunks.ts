// Ink parses each stdin chunk as one keypress. A held key (auto-repeat) or a
// busy event loop delivers several in one chunk — `\x7f\x7f`, or two CSI u
// sequences back to back — and Ink then treats the whole chunk as pasted text,
// raw escape bytes included. Splitting the chunk into keys keeps each one a
// keypress. Printable runs stay whole so typed or pasted text is still one
// event; \t, \n and \r stay inside them so a paste from a terminal without
// bracketed paste cannot submit mid-way.

const ESC = "\x1b";

const isKeyControl = (code: number): boolean =>
    (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;

// Length of the escape sequence starting at `i`, or null when it is cut off at
// the end of the input.
const escapeLength = (s: string, i: number): number | null => {
    let j = i + 1;
    if (j >= s.length) return null;
    if (s[j] === ESC) {
        if (j + 1 >= s.length) return null;
        if (s[j + 1] !== "[" && s[j + 1] !== "O") return 1;
        j += 1;
    }
    const introducer = s[j];
    if (introducer === "[") {
        j += 1;
        while (j < s.length && s.charCodeAt(j) >= 0x30 && s.charCodeAt(j) <= 0x3f) j += 1;
        while (j < s.length && s.charCodeAt(j) >= 0x20 && s.charCodeAt(j) <= 0x2f) j += 1;
        if (j >= s.length) return null;
        const final = s.charCodeAt(j);
        return final >= 0x40 && final <= 0x7e ? j + 1 - i : j - i;
    }
    if (introducer === "O") return j + 1 < s.length ? j + 2 - i : null;
    return j + (s.codePointAt(j)! > 0xffff ? 2 : 1) - i;
};

export interface SplitKeys {
    readonly keys: readonly string[];
    // An escape sequence cut off at the end, to be completed by the next chunk.
    readonly rest: string;
}

export const splitKeys = (s: string): SplitKeys => {
    const keys: string[] = [];
    let i = 0;
    while (i < s.length) {
        const code = s.charCodeAt(i);
        if (s[i] === ESC) {
            const len = escapeLength(s, i);
            if (len === null) return { keys, rest: s.slice(i) };
            keys.push(s.slice(i, i + len));
            i += len;
        } else if (isKeyControl(code)) {
            keys.push(s[i]!);
            i += 1;
        } else {
            let j = i + 1;
            while (j < s.length && s[j] !== ESC && !isKeyControl(s.charCodeAt(j))) j += 1;
            keys.push(s.slice(i, j));
            i = j;
        }
    }
    return { keys, rest: "" };
};

// What is left of a chunk once it is taken as text: no escape sequences and no
// control characters but tab, newline and carriage return. A stray ESC in the
// input buffer is sent to the terminal on every render, where it runs as a
// command.
export const stripControls = (s: string): string =>
    s
        .replace(/\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]?|O.?|.)?/gs, "")
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
