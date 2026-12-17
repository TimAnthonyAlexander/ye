import { writeOut } from "../cli/write.ts";

// With bracketed paste on, the terminal wraps every paste in these markers.
// Ye needs it for one case Ink cannot see: Cmd+V with only an image on the
// clipboard (a screenshot taken to the clipboard) pastes no text at all, and the
// terminal sends the two markers with nothing between them. That empty paste is
// the signal to read the clipboard image.
const START = "\x1b[200~";
const END = "\x1b[201~";

export type PasteScan =
    | { readonly kind: "none" }
    // A paste has begun and its end marker has not arrived yet.
    | { readonly kind: "wait" }
    | { readonly kind: "done"; readonly output: string; readonly emptyPastes: number };

// Strips every complete paste's markers out of `buf`, keeping its text, and
// counts the pastes that carried none.
export const scanPastes = (buf: string): PasteScan => {
    if (!buf.includes(START)) return { kind: "none" };
    let output = "";
    let emptyPastes = 0;
    let rest = buf;
    for (;;) {
        const start = rest.indexOf(START);
        if (start === -1) break;
        const end = rest.indexOf(END, start + START.length);
        if (end === -1) return { kind: "wait" };
        const text = rest.slice(start + START.length, end);
        if (text.length === 0) emptyPastes += 1;
        output += rest.slice(0, start) + text;
        rest = rest.slice(end + END.length);
    }
    return { kind: "done", output: output + rest, emptyPastes };
};

// Ink splits a chunk at every escape sequence and backspace byte, except inside
// paste markers, which it delivers as one input.
export const wrapPaste = (text: string): string => `${START}${text}${END}`;

const listeners = new Set<() => void>();

export const onEmptyPaste = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

export const emitEmptyPaste = (): void => {
    for (const l of listeners) l();
};

let enabled = false;

// Re-sent after a child that owned the terminal (Ctrl+G's editor): vim and
// friends turn the mode off on exit.
export const enableBracketedPaste = (): void => {
    if (!process.stdout.isTTY) return;
    writeOut("\x1b[?2004h");
    enabled = true;
};

export const disableBracketedPaste = (): void => {
    if (!enabled) return;
    writeOut("\x1b[?2004l");
    enabled = false;
};
