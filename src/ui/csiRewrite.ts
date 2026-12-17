import { readlineForNavKey } from "./keySequences.ts";

// Shift+Tab as Ink's parseKeypress knows it (`key.tab && key.shift`). Under
// the kitty protocol the terminal sends `ESC [ 9 ; 2 u` instead, and mapping
// that to a bare Tab silently dropped the Shift, so the mode never cycled.
const SHIFT_TAB = "\x1b[Z";

// Shift+Enter and Alt/Option+Enter insert a newline. Ink's Return has no shift
// flag and does not parse ESC CR at all, so both become a bare line feed, which
// Ink hands over as text and the input inserts. Mapped to CR, the Shift was
// dropped and the draft was sent.
const NEWLINE = "\n";
const LEGACY_OPTION_ENTER = "\x1b\r";

// Option+Backspace becomes Ctrl+W (delete the word before the cursor), one
// spelling for every terminal's variant of it.
const KILL_WORD_BACK = "\x17";
// What a terminal without the kitty protocol sends for Option+Backspace.
const LEGACY_OPTION_BACKSPACE = "\x1b\x7f";

// CSI u (kitty keyboard protocol): ESC [ codepoint [; modifier] u
const CSI_U_RE = /^\x1b\[(\d+)(?:;(\d+))?u$/;
// xterm modifyOtherKeys: ESC [ 27 ; modifier ; keycode ~
const MODIFY_OTHER_KEYS_RE = /^\x1b\[27;(\d+);(\d+)~$/;

const decodeMod = (m: number) => {
    const v = m - 1;
    return { shift: !!(v & 1), meta: !!(v & 2), ctrl: !!(v & 4) };
};

// Only @, letters and [\]^_ have a C0 control code; Ctrl+0 or Ctrl+9 has none
// and is dropped ("") rather than passed on as a raw escape sequence.
const ctrlChar = (code: number): string => (code >= 64 ? String.fromCodePoint(code & 0x1f) : "");

// Kitty functional key codepoints → legacy escape sequences.
// From https://sw.kovidgoyal.net/kitty/keyboard-protocol/#functional-key-definitions
const KITTY_MAP: Record<number, string> = {
    127: "\x7f", // Backspace → DEL
    9: "\t", // Tab
    13: "\r", // Return
    27: "\x1b", // Escape
    32: " ", // Space
    57376: "\x1b[3~", // Delete
    57377: "\x1b[2~", // Insert
    57378: "\x1b[A", // Up
    57379: "\x1b[B", // Down
    57380: "\x1b[D", // Left
    57381: "\x1b[C", // Right
    57382: "\x1b[H", // Home
    57383: "\x1b[F", // End
    57384: "\x1b[5~", // PageUp
    57385: "\x1b[6~", // PageDown
};

export const transform = (s: string): string | null => {
    if (s === LEGACY_OPTION_BACKSPACE) return KILL_WORD_BACK;
    if (s === LEGACY_OPTION_ENTER) return NEWLINE;
    let match: RegExpExecArray | null;

    const direct = readlineForNavKey(s);
    if (direct !== null) return direct;

    if ((match = CSI_U_RE.exec(s))) {
        const code = parseInt(match[1]!, 10);
        const mod = match[2] ? parseInt(match[2], 10) : 1;
        const rewritten = rewriteCsiU(code, mod);
        if (rewritten === null) return null;
        return readlineForNavKey(rewritten) ?? rewritten;
    }

    if ((match = MODIFY_OTHER_KEYS_RE.exec(s))) {
        const mod = parseInt(match[1]!, 10);
        const keycode = parseInt(match[2]!, 10);
        return rewriteModifyOtherKeys(keycode, mod);
    }

    return null;
};

const rewriteCsiU = (codepoint: number, modifier: number): string | null => {
    const m = decodeMod(modifier);
    if (codepoint === 9 && m.shift) return SHIFT_TAB;
    if (codepoint === 13 && (m.shift || m.meta)) return NEWLINE;

    // Backspace — the critical one: Ctrl+Backspace vs plain Backspace.
    if (codepoint === 127) {
        if (m.ctrl) return "\x17"; // Ctrl+W (readline kill-word)
        if (m.meta) return KILL_WORD_BACK; // Option+Backspace
        return "\x7f"; // Plain Backspace → DEL
    }

    // Printable ASCII with modifiers.
    if (codepoint >= 32 && codepoint <= 126) {
        const ch = String.fromCodePoint(codepoint);
        if (m.ctrl && !m.meta) return ctrlChar(codepoint);
        if (m.meta && !m.ctrl) return `\x1b${ch}`;
        return ch;
    }

    // Functional keys — encode as traditional ESC [ 1 ; modifier LETTER.
    const legacy = KITTY_MAP[codepoint];
    if (!legacy) return null;

    const kMod = 1 + (m.shift ? 1 : 0) + (m.meta ? 2 : 0) + (m.ctrl ? 4 : 0);
    if (kMod === 1) return legacy;

    // Arrows (legacy ends in a single letter like A/B/C/D)
    if (/^[A-Za-z]$/.test(legacy.slice(-1))) {
        return `\x1b[1;${kMod}${legacy.slice(-1)}`;
    }

    // ~-terminated (Home=H, End=F, PgUp/PgDn/Ins/Del)
    if (legacy.endsWith("~")) {
        const num = legacy.slice(2, -1); // e.g., "3" from "\x1b[3~"
        return `\x1b[${num};${kMod}~`;
    }

    // H/F home/end
    if (legacy.slice(-1) === "H" || legacy.slice(-1) === "F") {
        if (legacy.startsWith("\x1b[")) {
            const num = legacy.slice(2, -1) || "1";
            return `\x1b[${num};${kMod}${legacy.slice(-1)}`;
        }
    }

    return legacy;
};

const rewriteModifyOtherKeys = (keycode: number, modifier: number): string | null => {
    const m = decodeMod(modifier);

    if (keycode === 127) {
        if (m.ctrl) return "\x17"; // Ctrl+W
        if (m.meta) return KILL_WORD_BACK;
        return "\x7f";
    }

    if (keycode === 9) return m.shift ? SHIFT_TAB : "\t";
    if (keycode === 13) return m.shift || m.meta ? NEWLINE : "\r";
    if (keycode === 27) return "\x1b";
    if (keycode === 32) return " ";

    if (keycode >= 32 && keycode <= 126) {
        const ch = String.fromCodePoint(keycode);
        if (m.ctrl && !m.meta) return ctrlChar(keycode);
        if (m.meta && !m.ctrl) return `\x1b${ch}`;
        return ch;
    }

    return null;
};
