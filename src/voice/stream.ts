import { killGroup } from "../tools/bash/kill.ts";
import { FrameParser, type Frame } from "./frames.ts";
import type { Recording, SessionCommand } from "./session.ts";

// sherpa-onnx-vad-microphone-simulated-streaming-asr listens all the time,
// cuts speech into phrases at pauses (Silero VAD) and re-decodes the phrase in
// progress every 0.2s, which is what shows the words while Space is held. It
// would transcribe the room between holds too, so it is paused with SIGSTOP
// whenever no recording is open: a stopped process decodes nothing, and the
// audio of the pause is never seen (measured: a clip played while it was
// stopped never showed up). It writes with printf, which a pipe would buffer
// for seconds, so it runs on a terminal.
const READY = "Started. Please speak";
const PID = /^YE_VOICE_PID (\d+)/;
// A frame without a phrase in progress has no last line; it is closed once the
// lines stop.
const FRAME_IDLE_MS = 40;
// After the key is let go with no phrase open, a phrase may still be on its
// way: speech is seen 0.25s after it starts and decoded 0.2s later.
const LATE_SPEECH_MS = 800;
// After the key is let go, the longest wait for the last words.
const RELEASE_MAX_MS = 3000;
// It reprints every phrase of the session on each frame, so a long session is
// started over once it has this many.
const RECYCLE_PHRASES = 200;

// `clear` runs before every frame; PATH is emptied so it is not found (its
// escapes and its fork are skipped) and the program prints the rest as usual.
// The shell reports the program's pid, which pausing needs, and kills it when
// Ye's pid goes away.
const wrapper = (cmd: readonly string[]): readonly string[] => [
    "sh",
    "-c",
    `PATH=/nonexistent "$@" & c=$!; echo "YE_VOICE_PID $c"; while kill -0 ${process.pid} 2>/dev/null && kill -0 $c 2>/dev/null; do sleep 1; done; kill -9 $c 2>/dev/null; wait $c`,
    "sh",
    ...cmd,
];

export const CLOSED_REASON = "the microphone was closed";

// The program prints its whole configuration at startup, pages of it.
const CONFIG_DUMP = /^\w+Config\(/;

export const exitError = (lines: readonly string[], code: number | null): Error => {
    const tail = lines
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !PID.test(line) && !CONFIG_DUMP.test(line))
        .slice(-3)
        .join(" · ");
    return new Error(
        `the microphone program exited${code === null ? "" : ` ${code}`}${tail ? `: ${tail}` : ""}`,
    );
};

interface StreamRec {
    // Index of the first phrase that belongs to this recording.
    readonly base: number;
    readonly onText: ((text: string) => void) | undefined;
    text: string;
    stopping: boolean;
    framesAfterStop: number;
    done: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    readonly resolveListening: () => void;
    readonly rejectListening: (err: Error) => void;
    readonly resolveResult: (text: string) => void;
    readonly rejectResult: (err: Error) => void;
    readonly listening: Promise<void>;
    readonly result: Promise<string>;
}

// Hears everything while no recording is open: /voice-always's wake phrase
// listener. While one is attached the program is never paused.
export interface StreamListener {
    frame(frame: Frame): void;
    // A recording had the microphone; the first `seen` segments were its.
    interrupted(seen: number): void;
    // Not in the middle of a message, so the program may be started over.
    idle(): boolean;
    // The program ended: an error when it died, null when it was closed.
    closed(err: Error | null): void;
}

export class WarmStream {
    private readonly proc: Bun.Subprocess;
    private readonly parser = new FrameParser();
    private readonly lines: string[] = [];
    private pending = "";
    private frameTimer: ReturnType<typeof setTimeout> | null = null;
    private settleTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly ready: Promise<void>;
    private resolveReady!: () => void;
    private rejectReady!: (err: Error) => void;
    private child: number | null = null;
    private paused = false;
    private phrases: readonly string[] = [];
    private partial = "";
    private active: StreamRec | null = null;
    // The phrase in progress when the last recording ended, and what of it that
    // recording already returned, so the next one does not repeat it.
    private carry: { readonly index: number; readonly text: string } | null = null;
    private listener: StreamListener | null = null;
    private readonly onExit = (): void => this.close();
    private closeReason = CLOSED_REASON;
    dead = false;

    constructor(
        readonly key: string,
        command: SessionCommand,
    ) {
        this.ready = new Promise<void>((resolve, reject) => {
            this.resolveReady = resolve;
            this.rejectReady = reject;
        });
        this.ready.catch(() => {});
        const decoder = new TextDecoder();
        this.proc = Bun.spawn([...wrapper(command.cmd)], {
            env: { ...process.env, ...command.env },
            terminal: {
                cols: 4000,
                rows: 50,
                data: (_terminal, data) => this.onData(decoder.decode(data, { stream: true })),
            },
        });
        process.once("exit", this.onExit);
        void this.proc.exited.then((code) => this.onDied(code));
    }

    record(onText?: (text: string) => void): Recording {
        if (this.active !== null) this.finish(this.active, "");
        this.clearSettle();
        let resolveListening!: () => void;
        let rejectListening!: (err: Error) => void;
        const listening = new Promise<void>((resolve, reject) => {
            resolveListening = resolve;
            rejectListening = reject;
        });
        listening.catch(() => {});
        let resolveResult!: (text: string) => void;
        let rejectResult!: (err: Error) => void;
        const result = new Promise<string>((resolve, reject) => {
            resolveResult = resolve;
            rejectResult = reject;
        });
        result.catch(() => {});
        const rec: StreamRec = {
            base: this.phrases.length,
            onText,
            text: "",
            stopping: false,
            framesAfterStop: 0,
            done: false,
            timer: null,
            resolveListening,
            rejectListening,
            resolveResult,
            rejectResult,
            listening,
            result,
        };
        this.active = rec;
        this.listener?.interrupted(this.seen());
        this.resume();
        this.ready.then(
            () => rec.resolveListening(),
            (err: Error) => rec.rejectListening(err),
        );
        return {
            listening,
            stop: () => this.stop(rec),
            cancel: () => this.finish(rec, ""),
        };
    }

    listen(listener: StreamListener): void {
        this.listener = listener;
        this.clearSettle();
        listener.interrupted(this.seen());
        this.resume();
    }

    unlisten(listener: StreamListener): void {
        if (this.listener !== listener) return;
        this.listener = null;
        this.pauseIfIdle();
    }

    close(reason: string = CLOSED_REASON): void {
        if (!this.dead) this.closeReason = reason;
        this.shut(null);
    }

    private seen(): number {
        return this.phrases.length + (this.partial === "" ? 0 : 1);
    }

    private shut(err: Error | null): void {
        if (this.dead) return;
        this.dead = true;
        const listener = this.listener;
        this.listener = null;
        this.clearSettle();
        if (this.frameTimer !== null) clearTimeout(this.frameTimer);
        process.removeListener("exit", this.onExit);
        if (this.child !== null) {
            try {
                process.kill(this.child, "SIGKILL");
            } catch {
                // Already gone.
            }
        }
        killGroup(this.proc, "SIGKILL");
        this.proc.terminal?.close();
        listener?.closed(err);
    }

    private stop(rec: StreamRec): Promise<string> {
        if (rec.done || rec.stopping) return rec.result;
        rec.stopping = true;
        rec.timer = setTimeout(
            () => this.finish(rec, rec.text),
            this.partial === "" ? LATE_SPEECH_MS : RELEASE_MAX_MS,
        );
        return rec.result;
    }

    private finish(rec: StreamRec, text: string): void {
        if (rec.done) return;
        rec.done = true;
        if (rec.timer !== null) clearTimeout(rec.timer);
        if (this.active === rec) this.active = null;
        if (this.partial !== "") this.carry = { index: this.phrases.length, text: this.partial };
        rec.resolveResult(text);
        this.listener?.interrupted(this.seen());
        this.pauseIfIdle();
        // A phrase that never closes (noise the detector takes for speech)
        // would run on into the next hold: start over instead.
        if (!this.paused && this.listener === null) {
            this.settleTimer = setTimeout(() => {
                if (this.active === null && !this.paused) this.close();
            }, RELEASE_MAX_MS);
        }
    }

    private textOf(rec: StreamRec): string {
        const segments = [...this.phrases.slice(rec.base)];
        if (this.partial !== "") segments.push(this.partial);
        return segments
            .map((segment, i) => {
                const index = rec.base + i;
                const carry = this.carry;
                return carry !== null && carry.index === index && segment.startsWith(carry.text)
                    ? segment.slice(carry.text.length)
                    : segment;
            })
            .map((segment) => segment.trim())
            .filter((segment) => segment.length > 0)
            .join(" ");
    }

    private onFrame(frame: Frame): void {
        this.phrases = frame.sentences;
        this.partial = frame.partial;
        const rec = this.active;
        const listener = this.listener;
        if (rec === null && listener !== null) {
            listener.frame(frame);
            if (
                this.listener === listener &&
                this.partial === "" &&
                this.phrases.length >= RECYCLE_PHRASES &&
                listener.idle()
            ) {
                this.close();
            }
            return;
        }
        if (rec === null) {
            this.pauseIfIdle();
            return;
        }
        const text = this.textOf(rec);
        if (text !== rec.text) {
            rec.text = text;
            rec.onText?.(text);
        }
        if (!rec.stopping) return;
        rec.framesAfterStop += 1;
        // The phrase closed, or a frame decoded after the release covers
        // everything said before it.
        if (this.partial === "" || rec.framesAfterStop >= 2) {
            this.finish(rec, text);
        } else if (rec.framesAfterStop === 1 && rec.timer !== null) {
            clearTimeout(rec.timer);
            rec.timer = setTimeout(() => this.finish(rec, rec.text), RELEASE_MAX_MS);
        }
    }

    private resume(): void {
        if (!this.paused || this.child === null) return;
        this.paused = false;
        try {
            process.kill(this.child, "SIGCONT");
        } catch {
            // It died; onDied reports it.
        }
    }

    private pauseIfIdle(): void {
        if (this.dead || this.paused || this.active !== null || this.child === null) return;
        if (this.listener !== null) return;
        if (this.partial !== "") return;
        this.clearSettle();
        if (this.phrases.length >= RECYCLE_PHRASES) {
            this.close();
            return;
        }
        try {
            process.kill(this.child, "SIGSTOP");
            this.paused = true;
        } catch {
            // It died; onDied reports it.
        }
    }

    private clearSettle(): void {
        if (this.settleTimer !== null) clearTimeout(this.settleTimer);
        this.settleTimer = null;
    }

    private onData(text: string): void {
        this.pending += text;
        let index = this.pending.indexOf("\n");
        while (index !== -1) {
            this.onLine(this.pending.slice(0, index).replace(/\r$/, ""));
            this.pending = this.pending.slice(index + 1);
            index = this.pending.indexOf("\n");
        }
        if (this.frameTimer !== null) clearTimeout(this.frameTimer);
        this.frameTimer = setTimeout(() => {
            const frame = this.parser.flush();
            if (frame !== null) this.onFrame(frame);
        }, FRAME_IDLE_MS);
    }

    private onLine(line: string): void {
        this.lines.push(line);
        if (this.lines.length > 50) this.lines.shift();
        const pid = PID.exec(line);
        if (pid !== null) {
            this.child = Number(pid[1]);
            return;
        }
        if (line.includes(READY)) {
            this.resolveReady();
            if (this.active === null) this.pauseIfIdle();
            return;
        }
        const frame = this.parser.line(line);
        if (frame !== null) this.onFrame(frame);
    }

    private onDied(code: number | null): void {
        const err = this.dead ? new Error(this.closeReason) : exitError(this.lines, code);
        this.shut(err);
        this.rejectReady(err);
        const rec = this.active;
        this.active = null;
        if (rec === null || rec.done) return;
        rec.done = true;
        if (rec.timer !== null) clearTimeout(rec.timer);
        rec.rejectListening(err);
        rec.rejectResult(err);
    }
}
