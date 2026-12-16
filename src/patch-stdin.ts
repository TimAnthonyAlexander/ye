// Transform Kitty keyboard protocol (CSI u) and xterm modifyOtherKeys
// escape sequences into legacy sequences that Ink's parseKeypress natively
// understands. This gives us unambiguous Ctrl+Backspace, Ctrl+Arrow, and
// Option+Arrow events.
//
// Ink's App component reads stdin via the 'readable' event + read(), so we
// intercept process.stdin.read() and rewrite sequences before Ink sees them.
//
// Must be imported BEFORE any Ink module. Import at the very top of cli.tsx.

import { transform } from "./ui/csiRewrite.ts";
import {
    disableBracketedPaste,
    emitEmptyPaste,
    enableBracketedPaste,
    scanPastes,
} from "./ui/bracketedPaste.ts";
import { popKittyKeyboard, pushKittyKeyboard } from "./ui/kittyKeyboard.ts";

// Intercept process.stdin.read() to accumulate and transform Kitty/modifyOtherKeys
// sequences. Escape sequences can arrive split across multiple read() calls — a
// lone \x1b in one read, then [127;5u in the next. We buffer until a complete
// sequence is formed or until the data is clearly not a CSI u / modifyOtherKeys.
const originalRead = process.stdin.read.bind(process.stdin);

// Partial-sequence patterns. A partial CSI u starts with \x1b[ followed by
// digits and optionally a semicolon, but no terminating 'u'.
const PARTIAL_CSI_U = /^\x1b\[(?:\d+)?(?:;\d*)?$/;
// A partial modifyOtherKeys: \x1b[27 ; digits? ; digits?
const PARTIAL_MODIFY = /^\x1b\[27(?:;\d*)?(?:;\d*)?$/;

let buf = "";

process.stdin.read = function (size?: number) {
    const chunk = originalRead(size);
    if (chunk !== null) {
        buf += typeof chunk === "string" ? chunk : chunk.toString();
    }

    if (buf.length === 0) return chunk;

    // A paste is held until its end marker arrives, so Ink gets it in one piece
    // with the markers gone.
    const paste = scanPastes(buf);
    if (paste.kind === "wait") return null;
    if (paste.kind === "done") {
        buf = "";
        for (let i = 0; i < paste.emptyPastes; i++) emitEmptyPaste();
        return paste.output.length > 0 ? Buffer.from(paste.output) : null;
    }

    // Check for a complete CSI u or modifyOtherKeys sequence.
    const transformed = transform(buf);
    if (transformed !== null) {
        buf = "";
        return Buffer.from(transformed);
    }

    // If new data arrived and the buffer looks like the start of a
    // CSI u or modifyOtherKeys sequence, wait for the next read.
    if (chunk !== null && (PARTIAL_CSI_U.test(buf) || PARTIAL_MODIFY.test(buf) || buf === "\x1b")) {
        return null;
    }

    // Stream drained or buffer doesn't match a known partial — flush.
    const out = Buffer.from(buf);
    buf = "";
    return out;
} as typeof process.stdin.read;

// Push Kitty keyboard protocol to the terminal so we get unambiguous
// key+modifier sequences. Most modern terminals support this: Kitty,
// iTerm2 3.5+, WezTerm, Ghostty, foot; Terminal.app ignores it.
// Skipped when stdout is not a TTY: this module is imported at the top of
// cli.tsx, so an unguarded write prefixes piped --help/--version/-p output
// with the raw escape.
pushKittyKeyboard();
process.once("exit", popKittyKeyboard);
enableBracketedPaste();
process.once("exit", disableBracketedPaste);
