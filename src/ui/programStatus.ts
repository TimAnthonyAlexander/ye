import { holdAwake, releaseAwake } from "./keepAwake.ts";
import { cutEnd } from "./textWidth.ts";

// OSC 7501, the Program Status Protocol: tells the terminal whether ye is
// working, waiting on the user or finished, so a terminal that speaks it (Rex)
// can show it on an unfocused tab and notify when a chain finishes. Terminals
// must ignore OSCs they do not know, so no feature probe is needed.

export type ProgramState = "idle" | "working" | "done" | "blocked" | "error";
export type BlockedKind = "permission" | "question" | "auth";

export interface ProgramStatus {
    readonly state: ProgramState;
    readonly kind?: BlockedKind;
    readonly msg?: string;
}

const APP = "ye";
const MSG_MAX_CELLS = 200;

// A control character in msg makes the terminal discard the whole report.
// Bidi overrides are stripped as well, since the text is shown outside the grid.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;

export const statusMessage = (text: string): string =>
    cutEnd(text.replace(/\s+/g, " ").replace(UNSAFE, "").trim(), MSG_MAX_CELLS);

export const formatStatus = (status: ProgramStatus): string => {
    const pairs = [`state=${status.state}`];
    if (status.state === "blocked" && status.kind !== undefined) pairs.push(`kind=${status.kind}`);
    pairs.push(`app=${APP}`);
    const msg = status.msg === undefined ? "" : statusMessage(status.msg);
    if (msg.length > 0) pairs.push(`msg=${Buffer.from(msg, "utf8").toString("base64")}`);
    return `\x1b]7501;${pairs.join(":")}\x1b\\`;
};

let last: string | null = null;

export const reportStatus = (status: ProgramStatus): void => {
    if (status.state === "working") holdAwake();
    else releaseAwake();
    if (!process.stdout.isTTY) return;
    const seq = formatStatus(status);
    if (seq === last) return;
    last = seq;
    process.stdout.write(seq);
};
