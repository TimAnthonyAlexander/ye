import { STT_DIR } from "../storage/paths.ts";
import { killGroup } from "../tools/bash/kill.ts";
import { fileVadBinary, modelDir, vadModel, type Engine, type VoiceModel } from "./catalogue.ts";
import { threadCount } from "./install.ts";
import { logText } from "./session.ts";

export interface Segment {
    readonly start: number;
    readonly end: number;
    readonly text: string;
}

// `6.246 -- 11.552: And here comes the second sentence.`
const SEGMENT = /^(\d+(?:\.\d+)?) -- (\d+(?:\.\d+)?):(.*)$/;

export const parseSegment = (line: string): Segment | null => {
    const m = SEGMENT.exec(line.replace(/\r$/, ""));
    if (m === null) return null;
    const text = m[3]!.trim();
    return text.length === 0 ? null : { start: Number(m[1]), end: Number(m[2]), text };
};

const pad = (n: number): string => String(n).padStart(2, "0");

export const clock = (seconds: number): string => {
    const s = Math.max(0, Math.floor(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
};

export const transcribeCommand = (
    engine: Engine,
    model: VoiceModel,
    wav: string,
    language: string | undefined,
    root: string = STT_DIR,
): readonly string[] => [
    fileVadBinary(engine, root),
    `--silero-vad-model=${vadModel(root)}`,
    ...model.args(modelDir(model, root)),
    // Only Whisper takes a language; the others detect it or know one.
    ...(language !== undefined && model.id === "whisper-turbo"
        ? [`--whisper-language=${language}`]
        : []),
    `--num-threads=${threadCount()}`,
    wav,
];

export const formatTranscript = (segments: readonly Segment[], timestamps: boolean): string =>
    segments.map((s) => (timestamps ? `[${clock(s.start)}] ${s.text}` : s.text)).join("\n");

export type TranscriptionResult =
    | { readonly ok: true; readonly segments: readonly Segment[] }
    | { readonly ok: false; readonly error: string };

// The program prints each phrase as soon as it is decoded, but with printf,
// which a pipe would hold until the end; on a terminal every phrase arrives as
// it is done, which is what the progress line needs.
export const runTranscription = (
    cmd: readonly string[],
    env: Readonly<Record<string, string>>,
    signal: AbortSignal,
    onSegment: (segment: Segment) => void,
): Promise<TranscriptionResult> =>
    new Promise((resolve) => {
        const segments: Segment[] = [];
        const other: string[] = [];
        const decoder = new TextDecoder();
        let pending = "";
        const onLine = (line: string): void => {
            const segment = parseSegment(line);
            if (segment !== null) {
                segments.push(segment);
                onSegment(segment);
                return;
            }
            const text = logText(line.replace(/\r$/, ""));
            if (text.length === 0) return;
            other.push(text);
            if (other.length > 5) other.shift();
        };
        const proc = Bun.spawn([...cmd], {
            env: { ...process.env, ...env },
            terminal: {
                cols: 4000,
                rows: 50,
                data: (_terminal, data) => {
                    pending += decoder.decode(data, { stream: true });
                    let index = pending.indexOf("\n");
                    while (index !== -1) {
                        onLine(pending.slice(0, index));
                        pending = pending.slice(index + 1);
                        index = pending.indexOf("\n");
                    }
                },
            },
        });
        const kill = (): void => killGroup(proc, "SIGKILL");
        signal.addEventListener("abort", kill, { once: true });
        process.once("exit", kill);
        void proc.exited.then((code) => {
            signal.removeEventListener("abort", kill);
            process.removeListener("exit", kill);
            if (pending.length > 0) onLine(pending);
            proc.terminal?.close();
            if (signal.aborted) {
                resolve({ ok: false, error: "stopped" });
            } else if (code !== 0) {
                const tail = other.slice(-3).join(" · ");
                resolve({
                    ok: false,
                    error: `the speech recognizer exited ${code}${tail ? `: ${tail}` : ""}`,
                });
            } else {
                resolve({ ok: true, segments });
            }
        });
    });
