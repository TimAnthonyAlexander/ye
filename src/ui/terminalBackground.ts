import { writeOut } from "../cli/write.ts";

export interface Rgb {
    readonly r: number;
    readonly g: number;
    readonly b: number;
}

export type TerminalReply =
    | { readonly kind: "background"; readonly rgb: Rgb }
    | { readonly kind: "attributes" };

// OSC 11 answers each channel in 1 to 4 hex digits, ended by BEL or ST.
const BACKGROUND_REPLY =
    /\x1b\]11;rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})(?:\x07|\x1b\\)/gi;
// Primary device attributes. Every terminal answers it, and in order, so it
// arriving first means the background query went unanswered.
const ATTRIBUTES_REPLY = /\x1b\[\?[\d;]*c/g;
const UNFINISHED_BACKGROUND = /\x1b(?:\](?:1(?:1(?:;[^\x07\x1b]*)?)?)?)?$/;

const channel = (hex: string): number =>
    Math.round((parseInt(hex, 16) / (16 ** hex.length - 1)) * 255);

export interface ReplyScan {
    readonly replies: readonly TerminalReply[];
    readonly rest: string;
    // A reply cut off at the end of the chunk, to be completed by the next.
    readonly waiting: boolean;
}

// Takes terminal replies out of stdin before they can be read as keys. Waiting
// on a cut-off reply only while a query is out: on its own, ESC ] is Alt+].
export const scanReplies = (buf: string, expecting: boolean): ReplyScan => {
    const replies: TerminalReply[] = [];
    let rest = buf.replace(BACKGROUND_REPLY, (_, r: string, g: string, b: string) => {
        replies.push({ kind: "background", rgb: { r: channel(r), g: channel(g), b: channel(b) } });
        return "";
    });
    rest = rest.replace(ATTRIBUTES_REPLY, () => {
        replies.push({ kind: "attributes" });
        return "";
    });
    return { replies, rest, waiting: expecting && UNFINISHED_BACKGROUND.test(rest) };
};

let pending: ((reply: TerminalReply) => void) | null = null;

export const awaitingReply = (): boolean => pending !== null;

export const deliverReply = (reply: TerminalReply): void => pending?.(reply);

// Asks the terminal for its background colour before Ink takes stdin. Null
// when it does not say: no TTY, no answer in time, or a terminal that answers
// the attributes query but not this one.
export const queryTerminalBackground = (timeoutMs = 300): Promise<Rgb | null> => {
    const stdin = process.stdin;
    if (!stdin.isTTY || !process.stdout.isTTY) return Promise.resolve(null);
    return new Promise((resolve) => {
        const drain = (): void => {
            while (stdin.read() !== null);
        };
        const finish = (rgb: Rgb | null): void => {
            clearTimeout(timer);
            pending = null;
            stdin.off("readable", drain);
            stdin.setRawMode(false);
            resolve(rgb);
        };
        const timer = setTimeout(() => finish(null), timeoutMs);
        pending = (reply) => finish(reply.kind === "background" ? reply.rgb : null);
        stdin.setRawMode(true);
        stdin.on("readable", drain);
        writeOut("\x1b]11;?\x07\x1b[c");
    });
};

const mix = (a: Rgb, b: Rgb, t: number): Rgb => ({
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
});

const hex = ({ r, g, b }: Rgb): string =>
    `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;

export const isLight = ({ r, g, b }: Rgb): boolean =>
    (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.5;

const WHITE: Rgb = { r: 255, g: 255, b: 255 };
const BLACK: Rgb = { r: 0, g: 0, b: 0 };

export interface Surfaces {
    readonly surface: string;
    readonly surfaceRaised: string;
    readonly selection: string;
}

// Panels are the terminal's own background a step lighter, or darker on a
// light theme, so they read as raised on any palette.
export const surfacesFor = (bg: Rgb): Surfaces => {
    const light = isLight(bg);
    const toward = light ? BLACK : WHITE;
    return {
        surface: hex(mix(bg, toward, light ? 0.05 : 0.07)),
        surfaceRaised: hex(mix(bg, toward, light ? 0.09 : 0.12)),
        selection: hex(mix(bg, toward, light ? 0.16 : 0.22)),
    };
};
