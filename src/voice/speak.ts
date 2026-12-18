import { tmpdir } from "node:os";
import { join } from "node:path";
import { STT_DIR } from "../storage/paths.ts";
import { killGroup } from "../tools/bash/kill.ts";
import { SPEECH_MODEL, speakBinary, speechModelDir, type Engine } from "./catalogue.ts";
import { engineEnv, threadCount } from "./install.ts";

export interface SpeechCommand {
    readonly cmd: (lang: string, text: string) => readonly string[];
    readonly env: Readonly<Record<string, string>>;
}

// The program also writes what it plays to a file; one per process, so two
// Ye sessions never write the same one.
const OUTPUT = join(tmpdir(), `ye-speech-${process.pid}.wav`);

export const speechCommand = (engine: Engine, root: string = STT_DIR): SpeechCommand => ({
    cmd: (lang, text) => [
        speakBinary(engine, root),
        ...SPEECH_MODEL.args(speechModelDir(SPEECH_MODEL, root)),
        `--lang=${SPEECH_MODEL.languages.has(lang) ? lang : "en"}`,
        `--num-threads=${threadCount()}`,
        `--output-filename=${OUTPUT}`,
        text,
    ],
    env: engineEnv(engine, root),
});

interface Playing {
    readonly proc: { readonly pid: number; kill(sig?: number): void };
}

let playing: Playing | null = null;
const listeners = new Set<() => void>();

const changed = (): void => {
    for (const listener of listeners) listener();
};

export const isSpeaking = (): boolean => playing !== null;

export const onSpeakingChange = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

export const stopSpeaking = (): void => {
    const current = playing;
    if (current === null) return;
    playing = null;
    killGroup(current.proc, "SIGKILL");
    changed();
};

let exitHooked = false;

// Plays `text` and resolves when it has been played or stopped. Whatever was
// playing stops first.
export const speak = async (command: SpeechCommand, lang: string, text: string): Promise<void> => {
    stopSpeaking();
    if (!exitHooked) {
        exitHooked = true;
        process.once("exit", stopSpeaking);
    }
    const proc = Bun.spawn({
        cmd: [...command.cmd(lang, text)],
        env: { ...process.env, ...command.env },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        detached: true,
    });
    const mine: Playing = { proc };
    playing = mine;
    changed();
    await proc.exited;
    if (playing === mine) {
        playing = null;
        changed();
    }
};
