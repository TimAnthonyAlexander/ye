import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STT_DIR } from "../storage/paths.ts";

// One Ye process at a time has the microphone. With two windows listening for
// the same wake phrase, one spoken command ran in both. The lock names the
// holder and why it holds it: hands-free ("wake") or a Space hold ("hold").
export type MicUse = "wake" | "hold";

export interface MicHolder {
    readonly pid: number;
    readonly use: MicUse;
}

let lockDir = STT_DIR;

export const _setMicLockDir = (dir: string): void => {
    lockDir = dir;
};

const lockPath = (): string => join(lockDir, "mic.lock");

const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return (err as NodeJS.ErrnoException).code === "EPERM";
    }
};

const read = (): MicHolder | null => {
    try {
        const [pid, use] = readFileSync(lockPath(), "utf8").trim().split(" ");
        const n = Number(pid);
        if (!Number.isInteger(n) || n <= 0) return null;
        return { pid: n, use: use === "wake" ? "wake" : "hold" };
    } catch {
        return null;
    }
};

// The other live process holding the microphone, if any. A lock left by a
// process that died is nobody's.
export const otherHolder = (): MicHolder | null => {
    const holder = read();
    if (holder === null || holder.pid === process.pid || !alive(holder.pid)) return null;
    return holder;
};

export const ownsMic = (): boolean => read()?.pid === process.pid;

const write = (use: MicUse, exclusive: boolean): boolean => {
    try {
        mkdirSync(lockDir, { recursive: true });
        writeFileSync(lockPath(), `${process.pid} ${use}`, exclusive ? { flag: "wx" } : {});
        return true;
    } catch {
        return false;
    }
};

// A Space hold always gets the microphone: the user is pressing a key in this
// window. Hands-free gets it only from nobody or from a window that holds it
// for dictation alone, never from another window listening hands-free.
export const claimMic = (use: MicUse): boolean => {
    for (let attempt = 0; attempt < 3; attempt++) {
        const holder = read();
        if (holder !== null && holder.pid !== process.pid && alive(holder.pid)) {
            if (use === "wake" && holder.use === "wake") return false;
            return write(use, false);
        }
        if (holder !== null) return write(use, false);
        if (write(use, true)) return true;
        // An unreadable lock blocks everyone; it is nobody's.
        if (read() === null) rmSync(lockPath(), { force: true });
    }
    return false;
};

export const releaseMic = (): void => {
    if (ownsMic()) rmSync(lockPath(), { force: true });
};

process.once("exit", releaseMic);
