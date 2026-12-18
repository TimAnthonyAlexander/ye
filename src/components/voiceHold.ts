import type { Key } from "ink";
import { useEffect, useRef, useState } from "react";
import { lastSpaceAt, markSpace } from "../ui/spaceClock.ts";
import { HoldDetector } from "../voice/hold.ts";
import type { VoiceSetup } from "../voice/index.ts";
import { closeVoice, recordVoice, type Recording } from "../voice/session.ts";

export type VoiceStatus =
    | { readonly kind: "idle" }
    | { readonly kind: "starting" }
    // `text`: what was heard so far, on a model that streams.
    | { readonly kind: "listening"; readonly text: string; readonly live: boolean }
    | { readonly kind: "transcribing"; readonly text: string }
    | { readonly kind: "notice"; readonly text: string; readonly error: boolean };

interface VoiceHoldOptions {
    readonly voice: VoiceSetup | null;
    // Takes back spaces the hold typed before it was recognised as one.
    readonly removeSpaces: (count: number) => void;
    readonly insertText: (text: string) => void;
}

export interface VoiceHold {
    readonly status: VoiceStatus;
    // "consumed" when the key belonged to dictation and the input must not
    // handle it too.
    handleKey(input: string, key: Key): "consumed" | "pass";
}

const ONLY_SPACES = /^ +$/;

export const useVoiceHold = (options: VoiceHoldOptions): VoiceHold => {
    const [status, setStatus] = useState<VoiceStatus>({ kind: "idle" });
    const opts = useRef(options);
    opts.current = options;

    const detector = useRef(new HoldDetector());
    const session = useRef<Recording | null>(null);
    // "failed": the microphone died while the key may still be down. The rest
    // of that hold is swallowed instead of starting the program again.
    const phase = useRef<"idle" | "holding" | "transcribing" | "failed">("idle");
    const failedSpaceAt = useRef(0);
    const listening = useRef(false);
    const heard = useRef("");
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const noticeShown = useRef(false);

    const show = (next: VoiceStatus): void => {
        noticeShown.current = next.kind === "notice";
        setStatus(next);
    };

    const clearTimer = (): void => {
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = null;
    };

    const reset = (): void => {
        clearTimer();
        session.current?.cancel();
        session.current = null;
        phase.current = "idle";
        listening.current = false;
    };

    useEffect(() => reset, []);
    useEffect(() => {
        if (options.voice !== null) return;
        closeVoice();
        if (phase.current !== "idle") {
            reset();
            show({ kind: "idle" });
        }
    }, [options.voice]);

    const release = (): void => {
        clearTimer();
        const current = session.current;
        if (current === null || phase.current !== "holding") return;
        if (!listening.current) {
            reset();
            show({
                kind: "notice",
                text: "Keep holding Space until it says listening.",
                error: false,
            });
            return;
        }
        phase.current = "transcribing";
        show({ kind: "transcribing", text: heard.current });
        current.stop().then(
            (text) => {
                if (session.current !== current) return;
                session.current = null;
                phase.current = "idle";
                if (text.length > 0) {
                    opts.current.insertText(text);
                    show({ kind: "idle" });
                } else {
                    show({
                        kind: "notice",
                        text: "Heard nothing. If you spoke, check that this terminal may use the microphone.",
                        error: false,
                    });
                }
            },
            (err: unknown) => {
                if (session.current !== current) return;
                reset();
                show({ kind: "notice", text: messageOf(err), error: true });
            },
        );
    };

    // Released once no space has reached stdin for the release gap. The last
    // look waits for setImmediate, after the event loop has read stdin, so a
    // loop that was busy rendering cannot pass for a let-go key.
    const watchRelease = (gap: number): void => {
        const check = (): void => {
            const idle = performance.now() - lastSpaceAt();
            if (idle < gap) {
                timer.current = setTimeout(check, gap - idle);
                return;
            }
            setImmediate(() => {
                if (phase.current !== "holding") return;
                const again = performance.now() - lastSpaceAt();
                if (again < gap) timer.current = setTimeout(check, gap - again);
                else release();
            });
        };
        timer.current = setTimeout(check, gap);
    };

    const start = (setup: VoiceSetup): void => {
        const live = setup.command.streaming;
        heard.current = "";
        const current = recordVoice(setup.command, (text) => {
            if (session.current !== current) return;
            heard.current = text;
            if (phase.current === "holding" && listening.current) {
                show({ kind: "listening", text, live });
            } else if (phase.current === "transcribing") {
                show({ kind: "transcribing", text });
            }
        });
        session.current = current;
        phase.current = "holding";
        listening.current = false;
        show({ kind: "starting" });
        current.listening.then(
            () => {
                if (session.current !== current || phase.current !== "holding") return;
                listening.current = true;
                show({ kind: "listening", text: heard.current, live });
            },
            (err: unknown) => {
                if (session.current !== current) return;
                reset();
                phase.current = "failed";
                failedSpaceAt.current = performance.now();
                show({ kind: "notice", text: messageOf(err), error: true });
            },
        );
        watchRelease(detector.current.releaseGapMs());
    };

    const handleKey = (input: string, key: Key): "consumed" | "pass" => {
        const setup = opts.current.voice;
        if (setup === null) return "pass";
        const now = performance.now();
        const spaces = ONLY_SPACES.test(input);

        if (phase.current === "holding") {
            if (spaces) {
                markSpace(now);
                return "consumed";
            }
            if (key.escape) {
                reset();
                show({ kind: "idle" });
                return "consumed";
            }
            release();
            return "pass";
        }
        if (phase.current === "transcribing") {
            if (!key.escape) return "pass";
            reset();
            show({ kind: "idle" });
            return "consumed";
        }
        if (phase.current === "failed") {
            const gap = now - failedSpaceAt.current;
            failedSpaceAt.current = now;
            if (spaces && gap < detector.current.releaseGapMs()) return "consumed";
            phase.current = "idle";
        }

        if (noticeShown.current) show({ kind: "idle" });
        if (!spaces) {
            detector.current.other();
            return "pass";
        }
        markSpace(now);
        const typed = detector.current.space(input.length, now);
        if (typed === null) return "pass";
        opts.current.removeSpaces(typed - input.length);
        start(setup);
        return "consumed";
    };

    return { status, handleKey };
};

const messageOf = (err: unknown): string =>
    `Voice: ${err instanceof Error ? err.message : String(err)}`;
