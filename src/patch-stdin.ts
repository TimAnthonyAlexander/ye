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
import { splitKeys } from "./ui/keyChunks.ts";
import {
    emitEmptyPaste,
    enableBracketedPaste,
    scanPastes,
    wrapPaste,
} from "./ui/bracketedPaste.ts";
import { pushKittyKeyboard } from "./ui/kittyKeyboard.ts";
import {
    consumeMouse,
    consumeSelectionKey,
    restoreOnSignals,
    restoreTerminal,
} from "./ui/screen.ts";
import { markSpace } from "./ui/spaceClock.ts";
import { awaitingReply, deliverReply, scanReplies } from "./ui/terminalBackground.ts";

// Intercept process.stdin.read() to split chunks into single keys and rewrite
// Kitty/modifyOtherKeys sequences. Ink calls read() until it returns null and
// parses each result as one keypress, so keys are handed out one per call.
// Escape sequences can arrive split across reads — a lone \x1b in one, then
// [127;5u in the next — so a cut-off sequence waits for the next chunk.
const originalRead = process.stdin.read.bind(process.stdin);

let buf = "";
const ready: string[] = [];
let handedOut = false;

// One key per tick. React 19 commits a key's state update after the handler
// returns, so a second key handled in the same loop would see the state from
// before the first: ↓→ arriving together moved the cursor and changed the row
// it had just left. The rest are handed over on the next tick.
const next = (): Buffer | null => {
    if (handedOut) return null;
    const key = ready.shift();
    if (key === undefined) return null;
    handedOut = true;
    setImmediate(() => {
        handedOut = false;
        if (ready.length > 0) process.stdin.emit("readable");
    });
    return Buffer.from(key);
};

process.stdin.read = function (size?: number) {
    const chunk = originalRead(size);
    if (chunk !== null) {
        buf += typeof chunk === "string" ? chunk : chunk.toString();
    }

    if (buf.length === 0) return next();

    const replies = scanReplies(buf, awaitingReply());
    buf = replies.rest;
    for (const reply of replies.replies) deliverReply(reply);
    if (replies.waiting || buf.length === 0) return next();

    // A paste is held until its end marker arrives, so Ink gets it in one piece
    // with the markers gone.
    const paste = scanPastes(buf);
    if (paste.kind === "wait") return next();
    if (paste.kind === "done") {
        buf = "";
        for (let i = 0; i < paste.emptyPastes; i++) emitEmptyPaste();
        if (paste.output.length > 0) ready.push(wrapPaste(paste.output));
        return next();
    }

    const { keys, rest } = splitKeys(buf);
    for (const key of keys) {
        if (consumeMouse(key)) continue;
        const rewritten = transform(key) ?? key;
        if (consumeSelectionKey(key, rewritten)) continue;
        if (rewritten === "") continue;
        if (/^ +$/.test(rewritten)) markSpace();
        ready.push(rewritten);
    }
    buf = rest;
    return next();
} as typeof process.stdin.read;

// Push Kitty keyboard protocol to the terminal so we get unambiguous
// key+modifier sequences. Most modern terminals support this: Kitty,
// iTerm2 3.5+, WezTerm, Ghostty, foot; Terminal.app ignores it.
// Skipped when stdout is not a TTY: this module is imported at the top of
// cli.tsx, so an unguarded write prefixes piped --help/--version/-p output
// with the raw escape.
pushKittyKeyboard();
enableBracketedPaste();
process.once("exit", restoreTerminal);
restoreOnSignals();
