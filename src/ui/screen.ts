import { writeErr, writeOut } from "../cli/write.ts";
import { disableBracketedPaste, enableBracketedPaste } from "./bracketedPaste.ts";
import { popKittyKeyboard, pushKittyKeyboard } from "./kittyKeyboard.ts";

// Ye draws on the terminal's alternate screen, the way full-screen programs
// (htop, vim) do: the input stays on the bottom rows and the transcript fills
// the rest as a pane of its own, scrolled with PgUp/PgDn and the mouse wheel.
// Mouse reporting (1000 = buttons and wheel, 1006 = SGR encoding) is what gets
// the wheel to Ye at all; most terminals then select text with Shift held.
//
// The kitty keyboard protocol keeps a separate flag stack per screen, so the
// alternate screen gets its own push (and pop on the way out); the main
// screen's push from startup is popped by popKittyKeyboard, after this.
const ENTER = "\x1b[?1049h\x1b[2J\x1b[H\x1b[?1000h\x1b[?1006h\x1b[>1u";
const LEAVE = "\x1b[<u\x1b[?1006l\x1b[?1000l\x1b[?1049l";

let active = false;
let background = "";

// The frame is a row shorter than the terminal, so a fill drawn by Ink leaves
// the last row in the terminal's own colour. Setting the terminal's default
// background (OSC 11) covers it; OSC 111 puts the user's back on the way out,
// so $EDITOR and the shell never see ours.
export const setScreenBackground = (hex: string): void => {
    background = `\x1b]11;${hex}\x07`;
};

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
const ERASE_PREFIX = /^(?:\x1b\[(?:2K|1A|G|2J|3J|H))*/;
const CONTROL_SEQUENCE = /\x1b\[[0-9;?]*[A-Za-z]/g;

// The frame in a write, or null for a write that is no frame: Ink also writes
// bare control sequences (cli-cursor's hide), which drawn alone show nothing.
export const frameOf = (chunk: string): string | null => {
    const frame = chunk.replace(ERASE_PREFIX, "");
    return frame.replace(CONTROL_SEQUENCE, "").length > 0 ? frame : null;
};

// What Ink is given as stdout: process.stdout, with every frame recorded.
export const inkStdout = (): NodeJS.WriteStream => {
    const out = process.stdout;
    const write = (chunk: string, callback?: (error?: Error | null) => void): boolean => {
        lastFrame = frameOf(chunk) ?? lastFrame;
        return out.write(chunk, callback);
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
    writeOut(`\x1b[2J\x1b[H${lastFrame}`);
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

// An SGR mouse report: ESC [ < button ; column ; row, then M (press) or m
// (release).
const SGR_MOUSE = /^\x1b\[<(\d+);\d+;\d+[Mm]$/;

// True when `key` is a mouse report, which never reaches Ink as a keypress.
// Wheel notches are passed on; clicks and drags are dropped.
export const consumeMouse = (key: string): boolean => {
    const match = SGR_MOUSE.exec(key);
    if (match === null) return false;
    const button = parseInt(match[1]!, 10);
    // Bit 6 marks a wheel event; the low bits say which way. Shift, Alt and
    // Ctrl add 4, 8 and 16.
    if ((button & 64) !== 0 && key.endsWith("M")) {
        const direction = (button & 3) === 0 ? "up" : (button & 3) === 1 ? "down" : null;
        if (direction !== null) for (const listener of wheelListeners) listener(direction);
    }
    return true;
};
