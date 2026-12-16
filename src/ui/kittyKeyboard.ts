import { writeOut } from "../cli/write.ts";

// Every push needs a matching pop before exit: the terminal keeps the flags
// after the process dies, and the shell then receives CSI u keys it cannot
// decode (Option+Backspace arrives as `ESC[127;3u` and zsh prints `7;3u`).
// The re-push after a child owned the terminal is counted too, because an
// editor that restores its own flags on exit leaves ours on the stack.
let depth = 0;

export const pushKittyKeyboard = (): void => {
    if (!process.stdout.isTTY) return;
    writeOut("\x1b[>1u");
    depth++;
};

export const popKittyKeyboard = (): void => {
    if (depth === 0) return;
    writeOut(`\x1b[<${depth}u`);
    depth = 0;
};
