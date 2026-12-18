import { useEffect, useRef, useState } from "react";
import type { VoiceSetup } from "../voice/index.ts";
import { listenForWake } from "../voice/session.ts";
import { playWakeSound } from "../voice/sound.ts";
import { isSpeaking, onSpeakingChange, stopSpeaking } from "../voice/speak.ts";
import { WakeMachine, type WakeEvent } from "../voice/wake.ts";

export type AlwaysStatus =
    | { readonly kind: "off" }
    | { readonly kind: "waiting"; readonly phrase: string }
    | {
          readonly kind: "capturing";
          readonly text: string;
          readonly silenceSeconds: number;
          readonly talk: boolean;
      }
    | { readonly kind: "speaking" }
    | { readonly kind: "failed"; readonly text: string };

interface VoiceAlwaysOptions {
    readonly voice: VoiceSetup | null;
    // A prompt has the screen, or Enter would not send: what was said goes
    // into the draft instead.
    readonly canSend: boolean;
    // `talk`: read the reply to it aloud.
    readonly send: (text: string, talk: boolean) => void;
    readonly insert: (text: string) => void;
    readonly cancel: () => void;
    readonly clear: () => void;
}

export interface VoiceAlways {
    readonly status: AlwaysStatus;
    // Esc while a message is being gathered drops it.
    cancelCapture(): boolean;
}

const TICK_MS = 200;

export const useVoiceAlways = (options: VoiceAlwaysOptions): VoiceAlways => {
    const [status, setStatus] = useState<AlwaysStatus>({ kind: "off" });
    const opts = useRef(options);
    opts.current = options;
    const machine = useRef<WakeMachine | null>(null);
    const settings = options.voice?.always ?? null;

    useEffect(() => {
        const voice = opts.current.voice;
        const always = voice?.always ?? null;
        if (voice === null || always === null) {
            setStatus({ kind: "off" });
            return;
        }
        const waiting: AlwaysStatus = { kind: "waiting", phrase: always.label };
        const current = new WakeMachine(always);
        machine.current = current;
        let ticker: ReturnType<typeof setInterval> | null = null;
        const stopTicking = (): void => {
            if (ticker !== null) clearInterval(ticker);
            ticker = null;
        };
        const capturing = (text: string, talk: boolean): AlwaysStatus => ({
            kind: "capturing",
            text,
            silenceSeconds: always.silenceMs / 1000,
            talk,
        });

        const handle = (events: readonly WakeEvent[]): void => {
            for (const event of events) {
                switch (event.kind) {
                    case "woke":
                        if (always.sound) playWakeSound();
                        setStatus(capturing("", false));
                        ticker ??= setInterval(() => {
                            if (current.capturing) handle(current.tick(performance.now()));
                            else stopTicking();
                        }, TICK_MS);
                        break;
                    case "heard":
                        setStatus(capturing(event.text, event.talk));
                        break;
                    case "send":
                        stopTicking();
                        setStatus(waiting);
                        if (opts.current.canSend) opts.current.send(event.text, event.talk);
                        else opts.current.insert(event.text);
                        break;
                    case "empty":
                        stopTicking();
                        setStatus(waiting);
                        break;
                    case "cancel":
                        stopTicking();
                        // While a reply is read aloud, the cancel phrase stops
                        // the reading and nothing else.
                        if (isSpeaking()) {
                            stopSpeaking();
                            break;
                        }
                        setStatus(waiting);
                        opts.current.cancel();
                        break;
                    case "interrupt":
                        stopSpeaking();
                        break;
                    case "clear":
                        stopTicking();
                        setStatus(waiting);
                        if (opts.current.canSend) opts.current.clear();
                        break;
                }
            }
        };

        const speakingChanged = (): void => {
            stopTicking();
            current.mute(isSpeaking());
            setStatus(isSpeaking() ? { kind: "speaking" } : waiting);
        };
        const unsubscribe = onSpeakingChange(speakingChanged);
        if (isSpeaking()) speakingChanged();
        else setStatus(waiting);
        const stop = listenForWake(voice.command, {
            frame: (frame) => handle(current.frame(frame, performance.now())),
            interrupted: (seen) => {
                if (current.capturing) {
                    stopTicking();
                    setStatus(waiting);
                }
                current.interrupted(seen);
            },
            idle: () => !current.capturing,
            failed: (err) => {
                stopTicking();
                setStatus({ kind: "failed", text: `Voice: ${err.message}` });
            },
        });
        return () => {
            stop();
            unsubscribe();
            stopTicking();
            if (machine.current === current) machine.current = null;
        };
    }, [options.voice]);

    const cancelCapture = (): boolean => {
        const current = machine.current;
        if (current === null || !current.capturing) return false;
        current.cancelCapture();
        setStatus(
            settings === null ? { kind: "off" } : { kind: "waiting", phrase: settings.label },
        );
        return true;
    };

    return { status, cancelCapture };
};
