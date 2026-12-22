import { STT_DIR } from "../storage/paths.ts";
import { killGroup } from "../tools/bash/kill.ts";
import {
    micBinary,
    modelDir,
    streamBinary,
    vadModel,
    type Engine,
    type VoiceModel,
} from "./catalogue.ts";
import { engineEnv, threadCount } from "./install.ts";
import { claimMic, otherHolder, ownsMic, releaseMic } from "./micLock.ts";
import type { Frame } from "./frames.ts";
import { CLOSED_REASON, exitError, WarmStream, type StreamListener } from "./stream.ts";

// sherpa-onnx-microphone-offline loads the model, opens the microphone and
// toggles with Enter on stdin: Enter starts a recording, Enter stops it and the
// transcript is logged to stderr, then it waits for the next Enter. Started by
// the first hold, it stays up for the rest of the session, so every hold after
// that records at once.
const READY = "Press Enter to start";
const STARTED = "Start recording";
const RESULT = "Decoding Done! Result is:";

// While idle it keeps appending microphone samples (64 KB a second) to the
// buffer the next recording clears. An empty recording now and then clears it,
// so an idle day cannot grow it to gigabytes.
const FLUSH_MS = 5 * 60_000;

// Its log lines carry the source location: `…/file.cc:main:188 text`.
const LOG_PREFIX = /^.*?\.cc:[A-Za-z_]\w*:\d+ ?/;

export const logText = (line: string): string => line.replace(LOG_PREFIX, "").trim();

export interface Recording {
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
    // Shows the words while they are spoken (src/voice/stream.ts) rather than
    // only once the recording stops.
    readonly streaming: boolean;
}

export const sessionCommand = (
    engine: Engine,
    model: VoiceModel,
    root: string = STT_DIR,
): SessionCommand => ({
    cmd: [
        model.streams ? streamBinary(engine, root) : micBinary(engine, root),
        ...(model.streams ? [`--silero-vad-model=${vadModel(root)}`] : []),
        ...model.args(modelDir(model, root)),
        `--num-threads=${threadCount()}`,
    ],
    env: engineEnv(engine, root),
    streaming: model.streams,
});

// The program reads Enter with getchar and does not stop at end of input: if Ye
// died without killing it, it would spin a core and keep the microphone open
// for good. This shell watches Ye's pid and kills it when Ye is gone.
const watchdog = (cmd: readonly string[]): readonly string[] => [
    "sh",
    "-c",
    `exec 3<&0; "$@" <&3 & c=$!; while kill -0 ${process.pid} 2>/dev/null && kill -0 $c 2>/dev/null; do sleep 1; done; kill -9 $c 2>/dev/null; wait $c`,
    "sh",
    ...cmd,
];

interface Pending {
    // Not the user's: an empty recording that only clears the sample buffer.
    readonly flush: boolean;
    started: boolean;
    stopSent: boolean;
    cancelled: boolean;
    readonly resolveListening: () => void;
    readonly rejectListening: (err: Error) => void;
    readonly resolveResult: (text: string) => void;
    readonly rejectResult: (err: Error) => void;
    readonly result: Promise<string>;
}

type Phase = "loading" | "idle" | "startSent" | "recording" | "stopSent";

class WarmMic {
    private readonly proc: Bun.Subprocess<"pipe", "ignore", "pipe">;
    private readonly lines: string[] = [];
    private phase: Phase = "loading";
    private waiting: Pending | null = null;
    private active: Pending | null = null;
    private awaitingResult = false;
    private readonly flushTimer: ReturnType<typeof setInterval>;
    private readonly onExit = (): void => this.close();
    private closeReason = CLOSED_REASON;
    dead = false;

    constructor(
        readonly key: string,
        command: SessionCommand,
    ) {
        this.proc = Bun.spawn({
            cmd: [...watchdog(command.cmd)],
            env: { ...process.env, ...command.env },
            stdin: "pipe",
            stdout: "ignore",
            stderr: "pipe",
            detached: true,
        });
        process.once("exit", this.onExit);
        this.flushTimer = setInterval(() => this.flush(), FLUSH_MS);
        this.flushTimer.unref?.();
        void this.read();
    }

    record(_onText?: (text: string) => void): Recording {
        return this.start(false);
    }

    private start(flush: boolean): Recording {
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

        const rec: Pending = {
            flush,
            started: false,
            stopSent: false,
            cancelled: false,
            resolveListening,
            rejectListening,
            resolveResult,
            rejectResult,
            result,
        };
        if (this.waiting !== null) this.waiting.cancelled = true;
        this.waiting = rec;
        this.pump();

        return {
            listening,
            stop: () => {
                if (rec.cancelled) return Promise.resolve("");
                if (!rec.started) {
                    rec.cancelled = true;
                    return Promise.resolve("");
                }
                this.sendStop(rec);
                return rec.result;
            },
            cancel: () => {
                rec.cancelled = true;
                if (rec.started) this.sendStop(rec);
            },
        };
    }

    close(reason: string = CLOSED_REASON): void {
        if (this.dead) return;
        this.dead = true;
        this.closeReason = reason;
        clearInterval(this.flushTimer);
        process.removeListener("exit", this.onExit);
        killGroup(this.proc, "SIGKILL");
    }

    private flush(): void {
        if (this.phase !== "idle" || this.waiting !== null || this.active !== null) return;
        this.start(true);
    }

    private send(): void {
        this.proc.stdin.write("\n");
        void this.proc.stdin.flush();
    }

    private sendStop(rec: Pending): void {
        if (rec.stopSent) return;
        rec.stopSent = true;
        this.phase = "stopSent";
        this.send();
    }

    private pump(): void {
        const next = this.waiting;
        if (this.phase !== "idle" || next === null) return;
        this.waiting = null;
        if (next.cancelled) return;
        this.active = next;
        this.phase = "startSent";
        this.send();
    }

    private onLine(line: string): void {
        this.lines.push(line);
        if (this.lines.length > 50) this.lines.shift();
        const rec = this.active;
        if (this.awaitingResult) {
            this.awaitingResult = false;
            this.active = null;
            if (rec !== null && !rec.cancelled && !rec.flush) rec.resolveResult(logText(line));
            return;
        }
        if (line.includes(READY)) {
            this.phase = "idle";
            this.pump();
            return;
        }
        if (line.includes(STARTED) && rec !== null) {
            this.phase = "recording";
            rec.started = true;
            if (rec.cancelled || rec.flush) this.sendStop(rec);
            else rec.resolveListening();
            return;
        }
        if (line.includes(RESULT)) this.awaitingResult = true;
    }

    private async read(): Promise<void> {
        const reader = this.proc.stderr.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let index = buffer.indexOf("\n");
            while (index !== -1) {
                this.onLine(buffer.slice(0, index));
                buffer = buffer.slice(index + 1);
                index = buffer.indexOf("\n");
            }
        }
        const code = await this.proc.exited;
        const err = this.dead
            ? new Error(this.closeReason)
            : exitError(this.lines.map(logText), code);
        this.close();
        for (const rec of [this.active, this.waiting]) {
            if (rec === null) continue;
            rec.rejectListening(err);
            rec.rejectResult(err);
        }
        this.active = null;
        this.waiting = null;
    }
}

let warm: WarmMic | WarmStream | null = null;

// Another Ye process can take the microphone (a Space hold there), and this
// one must then let go at once. Checked twice a second while it holds it.
const LOCK_CHECK_MS = 500;
let lockTimer: ReturnType<typeof setInterval> | null = null;

const watchLock = (): void => {
    if (lockTimer !== null) return;
    lockTimer = setInterval(() => {
        if (warm === null || warm.dead) {
            warm = null;
            releaseMic();
            stopWatching();
            return;
        }
        if (ownsMic() || otherHolder() === null) return;
        const lost = warm;
        warm = null;
        stopWatching();
        lost.close("another Ye window took the microphone");
    }, LOCK_CHECK_MS);
    lockTimer.unref?.();
};

const stopWatching = (): void => {
    if (lockTimer !== null) clearInterval(lockTimer);
    lockTimer = null;
};

export interface WakeListener {
    frame(frame: Frame): void;
    interrupted(seen: number): void;
    idle(): boolean;
    // Gave up: the program died three times without hearing anything.
    failed(err: Error): void;
    // Another Ye window has the microphone (its pid), or this one has it again
    // (null).
    elsewhere(pid: number | null): void;
}

interface WakeArm {
    readonly key: string;
    readonly command: SessionCommand;
    readonly listener: WakeListener;
    stream: WarmStream | null;
    attached: StreamListener | null;
    failures: number;
    timer: ReturnType<typeof setTimeout> | null;
}

const MAX_WAKE_FAILURES = 3;
const WAKE_RETRY_MS = 1000;
const BUSY_RETRY_MS = 2000;

let wake: WakeArm | null = null;

const attach = (arm: WakeArm): void => {
    arm.timer = null;
    if (wake !== arm) return;
    if (warm !== null && warm.dead) warm = null;
    // Another model's program has the microphone; re-arming with that model
    // follows from the setup change that started it.
    if (warm !== null && (warm.key !== arm.key || !(warm instanceof WarmStream))) return;
    if (!claimMic("wake")) {
        arm.listener.elsewhere(otherHolder()?.pid ?? 0);
        arm.timer = setTimeout(() => attach(arm), BUSY_RETRY_MS);
        return;
    }
    arm.listener.elsewhere(null);
    const stream = warm ?? new WarmStream(arm.key, arm.command);
    warm = stream;
    watchLock();
    const attached: StreamListener = {
        frame: (frame) => {
            arm.failures = 0;
            arm.listener.frame(frame);
        },
        interrupted: (seen) => arm.listener.interrupted(seen),
        idle: () => arm.listener.idle(),
        closed: (err) => {
            if (warm === stream) warm = null;
            if (wake !== arm || arm.stream !== stream) return;
            arm.stream = null;
            arm.attached = null;
            if (err !== null) {
                arm.failures += 1;
                if (arm.failures >= MAX_WAKE_FAILURES) {
                    wake = null;
                    arm.listener.failed(err);
                    return;
                }
            }
            arm.timer = setTimeout(() => attach(arm), err === null ? 0 : WAKE_RETRY_MS);
        },
    };
    arm.stream = stream;
    arm.attached = attached;
    stream.listen(attached);
};

const disarm = (arm: WakeArm): void => {
    if (arm.timer !== null) clearTimeout(arm.timer);
    arm.timer = null;
    if (arm.stream !== null && arm.attached !== null) arm.stream.unlisten(arm.attached);
    arm.stream = null;
    arm.attached = null;
    if (wake === arm) wake = null;
    // Still kept for Space holds, but no longer listening: another window's
    // hands-free may have it.
    if (wake === null && ownsMic()) claimMic("hold");
};

// Hears everything said while no Space hold records, on the streaming program
// a hold uses, kept up across restarts. Returns the way to stop listening.
export const listenForWake = (command: SessionCommand, listener: WakeListener): (() => void) => {
    if (wake !== null) disarm(wake);
    const arm: WakeArm = {
        key: JSON.stringify(command),
        command,
        listener,
        stream: null,
        attached: null,
        failures: 0,
        timer: null,
    };
    wake = arm;
    attach(arm);
    return () => disarm(arm);
};

// Records through the session's microphone program, starting it on first use
// and again whenever the command changes (another model) or it died. `onText`
// gets the words heard so far, on a streaming model only.
export const recordVoice = (
    command: SessionCommand,
    onText?: (text: string) => void,
): Recording => {
    const key = JSON.stringify(command);
    if (warm !== null && (warm.dead || warm.key !== key)) {
        warm.close();
        warm = null;
    }
    // A hold always takes the microphone; with hands-free on, this window then
    // listens for the wake phrase and the other one waits.
    // Only a "hold" claim takes it from another window; "wake" then relabels it.
    claimMic("hold");
    if (wake !== null) claimMic("wake");
    warm ??= command.streaming ? new WarmStream(key, command) : new WarmMic(key, command);
    watchLock();
    const recording = warm.record(onText);
    // A wake arm waiting on another window takes over the program just made.
    if (wake !== null && wake.stream === null && wake.timer !== null) {
        clearTimeout(wake.timer);
        attach(wake);
    }
    // Without hands-free here, the microphone goes back once the hold ends,
    // so another window's hands-free can listen again.
    const handBack = (): void => {
        if (wake === null) releaseMic();
    };
    return {
        listening: recording.listening,
        stop: () => recording.stop().finally(handBack),
        cancel: () => {
            recording.cancel();
            handBack();
        },
    };
};

// Lets go of the microphone: dictation was switched off.
export const closeVoice = (): void => {
    if (wake !== null) disarm(wake);
    warm?.close();
    warm = null;
    stopWatching();
    releaseMic();
};
