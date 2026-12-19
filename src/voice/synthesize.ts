import { mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, extname } from "node:path";
import { STT_DIR } from "../storage/paths.ts";
import { killGroup } from "../tools/bash/kill.ts";
import { FFMPEG_HINT, fileWavSeconds, runFfmpeg, tempWav } from "./audioFile.ts";
import { SPEECH_MODEL, speechModelDir, synthBinary, type Engine } from "./catalogue.ts";
import { engineEnv, threadCount } from "./install.ts";
import { logText } from "./session.ts";

// The model writes WAV; every other format is a conversion through ffmpeg.
export const SPEAK_FORMATS: readonly string[] = [
    ".wav",
    ".mp3",
    ".m4a",
    ".aac",
    ".ogg",
    ".opus",
    ".flac",
];

export const synthCommand = (
    engine: Engine,
    lang: string,
    speed: number,
    text: string,
    out: string,
    root: string = STT_DIR,
): readonly string[] => [
    synthBinary(engine, root),
    ...SPEECH_MODEL.args(speechModelDir(SPEECH_MODEL, root)),
    `--lang=${lang}`,
    `--speed=${speed}`,
    `--num-threads=${threadCount()}`,
    `--output-filename=${out}`,
    text,
];

export interface SynthesizeOptions {
    readonly engine: Engine;
    readonly text: string;
    readonly lang: string;
    readonly speed: number;
    // Absolute; its extension picks the format.
    readonly out: string;
    readonly signal: AbortSignal;
    readonly ffmpeg: string | null;
    readonly root?: string;
}

export type SynthesizeResult =
    | { readonly ok: true; readonly seconds: number | null }
    | { readonly ok: false; readonly error: string };

const runSynth = async (
    cmd: readonly string[],
    env: Readonly<Record<string, string>>,
    signal: AbortSignal,
): Promise<string | null> => {
    const proc = Bun.spawn({
        cmd: [...cmd],
        env: { ...process.env, ...env },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
        detached: true,
    });
    const kill = (): void => killGroup(proc, "SIGKILL");
    signal.addEventListener("abort", kill, { once: true });
    process.once("exit", kill);
    try {
        const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
        if (signal.aborted) return "stopped";
        if (code === 0) return null;
        const tail = stderr
            .split("\n")
            .map(logText)
            .filter((l) => l.length > 0)
            .slice(-3)
            .join(" · ");
        return `the speech model exited ${code}${tail ? `: ${tail}` : ""}`;
    } finally {
        signal.removeEventListener("abort", kill);
        process.removeListener("exit", kill);
    }
};

// Writes to a temporary file and moves it into place, so a failed or stopped
// run never leaves half a file at the path asked for.
export const synthesizeToFile = async (opts: SynthesizeOptions): Promise<SynthesizeResult> => {
    const root = opts.root ?? STT_DIR;
    const ext = extname(opts.out).toLowerCase();
    if (ext !== ".wav" && opts.ffmpeg === null) {
        return {
            ok: false,
            error: `Writing ${ext} needs ffmpeg, which is not installed. ${FFMPEG_HINT}, or write a .wav file.`,
        };
    }
    const wav = tempWav("speak");
    const staged = `${opts.out}.${process.pid}.part${ext}`;
    try {
        const failed = await runSynth(
            synthCommand(opts.engine, opts.lang, opts.speed, opts.text, wav, root),
            engineEnv(opts.engine, root),
            opts.signal,
        );
        if (failed !== null) return { ok: false, error: failed };
        const seconds = await fileWavSeconds(wav);
        mkdirSync(dirname(opts.out), { recursive: true });
        if (ext === ".wav") {
            renameSync(wav, staged);
        } else {
            const converted = await runFfmpeg(opts.ffmpeg!, ["-i", wav, staged], opts.signal);
            if (!converted.ok) return { ok: false, error: converted.error };
        }
        renameSync(staged, opts.out);
        return { ok: true, seconds };
    } finally {
        rmSync(wav, { force: true });
        rmSync(staged, { force: true });
    }
};
