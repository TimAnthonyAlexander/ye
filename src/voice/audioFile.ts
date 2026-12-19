import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { killGroup } from "../tools/bash/kill.ts";

export const FFMPEG_HINT =
    "Install it (macOS: brew install ffmpeg; Debian/Ubuntu: sudo apt install ffmpeg)";

export const findFfmpeg = (): string | null => Bun.which("ffmpeg");

// The length of a WAV file from its header, or null when it is not one this
// reads: RIFF/WAVE with a fmt chunk before the data chunk.
export const wavSeconds = (bytes: Uint8Array): number | null => {
    if (bytes.length < 12) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = (at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));
    if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
    let byteRate = 0;
    for (let at = 12; at + 8 <= bytes.length; ) {
        const id = tag(at);
        const size = view.getUint32(at + 4, true);
        if (id === "fmt " && at + 20 <= bytes.length) byteRate = view.getUint32(at + 16, true);
        if (id === "data") return byteRate > 0 ? size / byteRate : null;
        at += 8 + size + (size % 2);
    }
    return null;
};

export const fileWavSeconds = async (path: string): Promise<number | null> =>
    wavSeconds(new Uint8Array(await Bun.file(path).slice(0, 4096).arrayBuffer()));

let sequence = 0;

export const tempWav = (label: string): string =>
    join(tmpdir(), `ye-${label}-${process.pid}-${++sequence}.wav`);

export type Converted = { readonly ok: true } | { readonly ok: false; readonly error: string };

// Runs ffmpeg once; the last lines of its stderr are the error.
export const runFfmpeg = async (
    ffmpeg: string,
    args: readonly string[],
    signal: AbortSignal,
): Promise<Converted> => {
    const proc = Bun.spawn({
        cmd: [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args],
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
        detached: true,
    });
    const onAbort = (): void => killGroup(proc, "SIGKILL");
    signal.addEventListener("abort", onAbort, { once: true });
    try {
        const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
        if (signal.aborted) return { ok: false, error: "stopped" };
        if (code === 0) return { ok: true };
        const tail = stderr.trim().split("\n").slice(-3).join(" · ");
        return { ok: false, error: `ffmpeg exited ${code}${tail ? `: ${tail}` : ""}` };
    } finally {
        signal.removeEventListener("abort", onAbort);
    }
};

export interface PreparedAudio {
    readonly wav: string;
    readonly seconds: number | null;
    cleanup(): void;
}

// What the recognizer reads: 16 kHz mono 16-bit WAV. Anything else, video
// included, goes through ffmpeg; a WAV is read as it is when there is none.
export const prepareAudio = async (
    path: string,
    signal: AbortSignal,
    ffmpeg: string | null = findFfmpeg(),
): Promise<PreparedAudio | { readonly error: string }> => {
    if (ffmpeg === null) {
        if (extname(path).toLowerCase() !== ".wav") {
            return {
                error: `Reading ${extname(path) || "this file"} needs ffmpeg, which is not installed. ${FFMPEG_HINT}, or convert the file to WAV first.`,
            };
        }
        return { wav: path, seconds: await fileWavSeconds(path), cleanup: () => {} };
    }
    const wav = tempWav("transcribe");
    const cleanup = (): void => rmSync(wav, { force: true });
    const converted = await runFfmpeg(
        ffmpeg,
        ["-i", path, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav],
        signal,
    );
    if (!converted.ok) {
        cleanup();
        return { error: `Could not read the audio of ${path}: ${converted.error}` };
    }
    return { wav, seconds: await fileWavSeconds(wav), cleanup };
};
