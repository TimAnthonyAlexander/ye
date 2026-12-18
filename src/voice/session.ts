import { STT_DIR } from "../storage/paths.ts";
import { micBinary, modelDir, type Engine, type VoiceModel } from "./catalogue.ts";
import { engineEnv, threadCount } from "./install.ts";

// sherpa-onnx-microphone-offline keeps the model loaded and the microphone
// open, and toggles with Enter on stdin: Enter starts a recording, Enter stops
// it and the transcript is logged to stderr. One process lives for one hold:
// kept warm, it would hold the microphone open (and the OS's recording
// indicator on) between dictations.
const READY = "Press Enter to start";
const STARTED = "Start recording";
const RESULT = "Decoding Done! Result is:";

// Its log lines carry the source location: `…/file.cc:main:188 text`.
const LOG_PREFIX = /^.*?\.cc:[A-Za-z_]\w*:\d+ ?/;

export const logText = (line: string): string => line.replace(LOG_PREFIX, "").trim();

export interface VoiceSession {
    // Resolves once the microphone is recording; rejects when the program dies
    // before that.
    readonly listening: Promise<void>;
    // Ends the recording and resolves with what was heard ("" for nothing).
    stop(): Promise<string>;
    cancel(): void;
}

export interface SessionCommand {
    readonly cmd: readonly string[];
    readonly env: Readonly<Record<string, string>>;
}

export const sessionCommand = (
    engine: Engine,
    model: VoiceModel,
    root: string = STT_DIR,
): SessionCommand => ({
    cmd: [
        micBinary(engine, root),
        ...model.args(modelDir(model, root)),
        `--num-threads=${threadCount()}`,
    ],
    env: engineEnv(engine, root),
});

const failureOf = (lines: readonly string[], code: number | null): Error => {
    const tail = lines
        .map(logText)
        .filter((line) => line.length > 0)
        .slice(-3)
        .join(" · ");
    return new Error(
        `the microphone program exited${code === null ? "" : ` ${code}`}${tail ? `: ${tail}` : ""}`,
    );
};

export const startVoiceSession = (command: SessionCommand): VoiceSession => {
    const proc = Bun.spawn({
        cmd: [...command.cmd],
        env: { ...process.env, ...command.env },
        stdin: "pipe",
        stdout: "ignore",
        stderr: "pipe",
    });

    const lines: string[] = [];
    let readySeen = false;
    let started = false;
    let stopping = false;
    let awaitingResult = false;
    let finished = false;

    let resolveListening!: () => void;
    let rejectListening!: (err: Error) => void;
    const listening = new Promise<void>((resolve, reject) => {
        resolveListening = resolve;
        rejectListening = reject;
    });
    // A caller that cancels before listening never awaits it.
    listening.catch(() => {});

    let resolveResult!: (text: string) => void;
    let rejectResult!: (err: Error) => void;
    const result = new Promise<string>((resolve, reject) => {
        resolveResult = resolve;
        rejectResult = reject;
    });
    result.catch(() => {});

    const finish = (): void => {
        if (finished) return;
        finished = true;
        proc.kill(9);
    };

    const send = (): void => {
        proc.stdin.write("\n");
        void proc.stdin.flush();
    };

    const onLine = (line: string): void => {
        lines.push(line);
        if (lines.length > 50) lines.shift();
        if (awaitingResult) {
            awaitingResult = false;
            resolveResult(logText(line));
            finish();
            return;
        }
        if (!readySeen && line.includes(READY)) {
            readySeen = true;
            send();
            return;
        }
        if (!started && line.includes(STARTED)) {
            started = true;
            resolveListening();
            return;
        }
        if (line.includes(RESULT)) awaitingResult = true;
    };

    void (async () => {
        const reader = proc.stderr.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index = buffer.indexOf("\n");
            while (index !== -1) {
                onLine(buffer.slice(0, index));
                buffer = buffer.slice(index + 1);
                index = buffer.indexOf("\n");
            }
        }
        const code = await proc.exited;
        finished = true;
        const err = failureOf(lines, code);
        if (!started) rejectListening(err);
        if (stopping) rejectResult(err);
    })();

    return {
        listening,
        stop: () => {
            if (finished || !started) {
                finish();
                return Promise.resolve("");
            }
            if (!stopping) {
                stopping = true;
                send();
            }
            return result;
        },
        cancel: finish,
    };
};
