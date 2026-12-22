import { writeErr, writeOut } from "../cli/write.ts";
import { disableBracketedPaste, enableBracketedPaste } from "./bracketedPaste.ts";
import { copyToClipboard } from "./clipboard.ts";
import { popKittyKeyboard, pushKittyKeyboard } from "./kittyKeyboard.ts";
import {
    lineAt,
    ordered,
    paintRange,
    restoreRows,
    selectedText,
    withSavedCursor,
    wordAt,
    type Point,
    type Range,
} from "./selection.ts";

// Ye draws on the terminal's alternate screen, the way full-screen programs
// (htop, vim) do: the input stays on the bottom rows and the transcript fills
// the rest as a pane of its own, scrolled with PgUp/PgDn and the mouse wheel.
// Mouse reporting (1000 = buttons and wheel, 1002 = drags, 1006 = SGR
// encoding) gets the wheel to Ye, and with it every click, so the terminal no
// longer selects text: Ye selects it itself, below.
//
// The kitty keyboard protocol keeps a separate flag stack per screen, so the
// alternate screen gets its own push (and pop on the way out); the main
// screen's push from startup is popped by popKittyKeyboard, after this.
const ENTER = "\x1b[?1049h\x1b[2J\x1b[H\x1b[?1000h\x1b[?1002h\x1b[?1006h\x1b[>1u";
const LEAVE = "\x1b[<u\x1b[?1006l\x1b[?1002l\x1b[?1000l\x1b[?1049l";

let active = false;
let background = "";

// The frame is a row shorter than the terminal, so a fill drawn by Ink leaves
// the last row in the terminal's own colour. Setting the terminal's default
// background (OSC 11) covers it; OSC 111 puts the user's back on the way out,
// so $EDITOR and the shell never see ours.
export const setScreenBackground = (hex: string): void => {
    background = `\x1b]11;${hex}\x07`;
};

export const isFullscreen = (): boolean => active;

export const enterFullscreen = (): void => {
    if (active || !process.stdout.isTTY) return;
    writeOut(ENTER + background);
    active = true;
};

export const leaveFullscreen = (): void => {
    if (!active) return;
    writeOut((background.length > 0 ? "\x1b]111\x07" : "") + LEAVE);
    active = false;
};

// Everything Ye changed about the terminal, undone in the order it has to be:
// the main screen's kitty flags can only be popped once back on it.
export const restoreTerminal = (): void => {
    leaveFullscreen();
    popKittyKeyboard();
    disableBracketedPaste();
};

// Ink's signal-exit re-raises a signal with process.kill, so the "exit" event
// never runs and a SIGTERM would leave the shell on the alternate screen with
// every mouse move typing escape codes. A listener of our own restores the
// terminal and exits, which runs the other "exit" hooks too; with one present,
// signal-exit no longer re-raises.
const SIGNAL_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

export const restoreOnSignals = (): void => {
    for (const signal of Object.keys(SIGNAL_CODES) as (keyof typeof SIGNAL_CODES)[]) {
        process.once(signal, () => {
            restoreTerminal();
            process.exit(SIGNAL_CODES[signal]);
        });
    }
};

// A crash that escapes main(), such as a rejection nobody awaited, is printed
// before the "exit" hooks run, so it would land on the alternate screen and be
// thrown away with it. Leave first, then print it where it stays.
export const restoreOnCrash = (): void => {
    const crash = (error: unknown): void => {
        restoreTerminal();
        const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
        writeErr(`${text}\n`);
        process.exit(1);
    };
    process.on("uncaughtException", crash);
    process.on("unhandledRejection", crash);
};

// The frame Ink last wrote, without the erase sequences in front of it. Ink
// skips writing a frame identical to the last one, so after the screen has been
// blanked under it the only way back is to write this one again.
let lastFrame = "";
// With the input's caret shown as the terminal's own cursor (useCursor), Ink
// hides it and walks back to the frame's bottom before a frame, and after it
// moves up to the caret and shows it again. Both are cursor moves, not frame.
const ERASE_PREFIX = /^(?:\x1b\[(?:2K|\d*A|\d*B|\d*G|2J|3J|H|\?25l))*/;
const CURSOR_SUFFIX = /(?:\x1b\[\d+A)?\x1b\[\d+G\x1b\[\?25h$/;
const CONTROL_SEQUENCE = /\x1b\[[0-9;?]*[A-Za-z]/g;
const SHOW_CURSOR = "\x1b[?25h";
const HIDE_CURSOR = "\x1b[?25l";

// The moves that put the cursor on the caret from the frame's bottom row, as
// Ink last wrote them, or "" while the cursor is hidden.
let caretMove = "";

const trackCursor = (chunk: string): void => {
    const shown = chunk.lastIndexOf(SHOW_CURSOR);
    const hidden = chunk.lastIndexOf(HIDE_CURSOR);
    if (shown > hidden) caretMove = CURSOR_SUFFIX.exec(chunk)?.[0] ?? caretMove;
    else if (hidden >= 0) caretMove = "";
};

// The frame in a write, or null for a write that is no frame: Ink also writes
// bare control sequences (the cursor's hide, show and moves), which drawn alone
// show nothing.
export const frameOf = (chunk: string): string | null => {
    const frame = chunk.replace(ERASE_PREFIX, "").replace(CURSOR_SUFFIX, "");
    return frame.replace(CONTROL_SEQUENCE, "").length > 0 ? frame : null;
};

const frameListeners = new Set<() => void>();

// Called after each frame is written, when Ink's layout matches the screen.
export const onFrame = (listener: () => void): (() => void) => {
    frameListeners.add(listener);
    return () => {
        frameListeners.delete(listener);
    };
};

// A sequence that moves the cursor, hidden while it moves when it is shown:
// a terminal's cursor trail would otherwise draw every move.
const whileHidden = (sequence: string): string =>
    sequence.length === 0 || caretMove === "" ? sequence : HIDE_CURSOR + sequence + SHOW_CURSOR;

// What Ink is given as stdout: process.stdout, with every frame recorded and
// the selection painted again over it, since a frame overwrites every row.
export const inkStdout = (): NodeJS.WriteStream => {
    const out = process.stdout;
    const write = (chunk: string, callback?: (error?: Error | null) => void): boolean => {
        trackCursor(chunk);
        const frame = frameOf(chunk);
        if (frame === null) return out.write(chunk, callback);
        lastFrame = frame;
        painted = [];
        const written = out.write(chunk + whileHidden(repaint()), callback);
        for (const listener of frameListeners) listener();
        return written;
    };
    return new Proxy(out, {
        get(target, prop) {
            if (prop === "write") return write;
            const value: unknown = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
        },
    });
};

// Blank the screen and write the last frame again from the top, where Ink put
// it. For a resize, whose rewrapped rows are no longer where Ink drew them, and
// for coming back from a program that had the terminal.
export const redrawScreen = (): void => {
    if (!active) return;
    selection = null;
    painted = [];
    // Ink keeps placing the cursor relative to where it left it, on the caret.
    writeOut(`${caretMove === "" ? "" : HIDE_CURSOR}\x1b[2J\x1b[H${lastFrame}${caretMove}`);
};

// Runs `fn` on the normal screen, for a child that takes over the terminal
// ($EDITOR, `dario login`), and comes back with the screen redrawn. The main
// screen's kitty flags are pushed again before leaving it, because an editor
// that restores its own flags on exit leaves ours popped.
export const onMainScreen = <T>(fn: () => T): T => {
    const was = active;
    leaveFullscreen();
    try {
        return fn();
    } finally {
        pushKittyKeyboard();
        enableBracketedPaste();
        if (was) {
            enterFullscreen();
            redrawScreen();
        }
    }
};

type WheelListener = (direction: "up" | "down") => void;
const wheelListeners = new Set<WheelListener>();

export const onWheel = (listener: WheelListener): (() => void) => {
    wheelListeners.add(listener);
    return () => {
        wheelListeners.delete(listener);
    };
};

// The selection on screen, the rows its highlight is painted on, and the drag
// that is making it.
let selection: Range | null = null;
let painted: readonly number[] = [];
let anchor: Point | null = null;
let lastClick = { at: 0, row: 0, col: 0, count: 0 };
const MULTI_CLICK_MS = 500;

const frameLines = (): readonly string[] => lastFrame.split("\n");

const repaint = (): string => {
    if (selection === null) return "";
    const paint = paintRange(frameLines(), selection);
    painted = paint.rows;
    return withSavedCursor(paint.sequence);
};

const select = (next: Range | null): void => {
    const restore = restoreRows(frameLines(), painted);
    painted = [];
    selection = next;
    const sequence = whileHidden(withSavedCursor(restore) + repaint());
    if (active && sequence.length > 0) process.stdout.write(sequence);
};

const copyListeners = new Set<() => void>();

export const onCopy = (listener: () => void): (() => void) => {
    copyListeners.add(listener);
    return () => {
        copyListeners.delete(listener);
    };
};

const copySelection = (): void => {
    if (selection === null) return;
    const text = selectedText(frameLines(), selection);
    if (text.length === 0) return;
    void copyToClipboard(text)
        .then(() => {
            for (const listener of copyListeners) listener();
        })
        .catch(() => {});
};

const press = (at: Point): void => {
    const now = Date.now();
    const again =
        now - lastClick.at < MULTI_CLICK_MS && lastClick.row === at.row && lastClick.col === at.col;
    const count = again ? (lastClick.count % 3) + 1 : 1;
    lastClick = { at: now, row: at.row, col: at.col, count };
    anchor = count === 1 ? at : null;
    if (count === 1) select(null);
    else select(count === 2 ? wordAt(frameLines(), at) : lineAt(frameLines(), at));
};

// An SGR mouse report: ESC [ < button ; column ; row, then M (press, drag) or
// m (release).
const SGR_MOUSE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/;

// True when `key` is a mouse report, which never reaches Ink as a keypress.
export const consumeMouse = (key: string): boolean => {
    const match = SGR_MOUSE.exec(key);
    if (match === null) return false;
    const button = parseInt(match[1]!, 10);
    const at = { col: parseInt(match[2]!, 10), row: parseInt(match[3]!, 10) };
    const released = match[4] === "m";
    // Bit 6 marks a wheel event, bit 5 a drag; the low bits name the button,
    // 0 the left one. Shift, Alt and Ctrl add 4, 8 and 16.
    if ((button & 64) !== 0) {
        if (released) return true;
        const direction = (button & 3) === 0 ? "up" : (button & 3) === 1 ? "down" : null;
        if (direction === null) return true;
        // The text moves under a selection that stays put.
        if (selection !== null) select(null);
        for (const listener of wheelListeners) listener(direction);
        return true;
    }
    if ((button & 3) !== 0) return true;
    if (released) {
        anchor = null;
        copySelection();
    } else if ((button & 32) !== 0) {
        if (anchor !== null) select(ordered(anchor, at));
    } else {
        press(at);
    }
    return true;
};

// Ctrl+C with a selection copies it rather than reaching the app, where it
// would clear the draft or stop the turn; so do Cmd+C and Ctrl+Shift+C where the
// kitty protocol reports them. Any other key clears the selection.
const COPY_KEY = /^\x1b\[(?:99|67)(?::\d+)*;(?:5|6|9|10)(?::\d+)?u$/;

export const consumeSelectionKey = (raw: string, key: string): boolean => {
    if (selection === null) return false;
    const copy = key === "\x03" || COPY_KEY.test(raw);
    if (copy) copySelection();
    select(null);
    return copy;
};
