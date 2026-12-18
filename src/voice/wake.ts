import type { VoiceConfig } from "../config/types.ts";
import type { Frame } from "./frames.ts";

export const DEFAULT_WAKE_PHRASES = "hey clanker";
export const DEFAULT_SILENCE_SECONDS = 2.2;
const CANCEL_WORDS = ["stop", "stop please", "cancel"];

// Unset cancel phrases follow the wake phrases: each one followed by stop,
// stop please or cancel.
export const cancelPhrasesOf = (voice: VoiceConfig | undefined): string =>
    voice?.cancelPhrases ??
    (voice?.wakePhrases ?? DEFAULT_WAKE_PHRASES)
        .split(",")
        .map((phrase) => phrase.trim())
        .filter((phrase) => phrase.length > 0)
        .flatMap((phrase) => CANCEL_WORDS.map((word) => `${phrase} ${word}`))
        .join(", ");

type Phrase = readonly string[];

export interface WakeSettings {
    readonly wake: readonly Phrase[];
    readonly stop: readonly Phrase[];
    readonly cancel: readonly Phrase[];
    readonly silenceMs: number;
    readonly sound: boolean;
    // The first wake phrase as written, for the screen.
    readonly label: string;
}

const norm = (word: string): string =>
    word
        .toLowerCase()
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .replace(/[^\p{L}\p{N}]/gu, "");

export const parsePhrases = (text: string | undefined): readonly Phrase[] =>
    (text ?? "")
        .split(",")
        .map((phrase) =>
            phrase
                .split(/\s+/)
                .map(norm)
                .filter((word) => word.length > 0),
        )
        .filter((phrase) => phrase.length > 0);

export const wakeSettings = (voice: VoiceConfig | undefined): WakeSettings => {
    const wakeText = voice?.wakePhrases ?? DEFAULT_WAKE_PHRASES;
    const wake = parsePhrases(wakeText);
    return {
        wake: wake.length > 0 ? wake : parsePhrases(DEFAULT_WAKE_PHRASES),
        stop: parsePhrases(voice?.stopPhrases),
        cancel: parsePhrases(cancelPhrasesOf(voice)),
        silenceMs: (voice?.silenceSeconds ?? DEFAULT_SILENCE_SECONDS) * 1000,
        sound: voice?.wakeSound ?? true,
        label: wake.length > 0 ? wakeText.split(",")[0]!.trim() : DEFAULT_WAKE_PHRASES,
    };
};

const distance = (a: string, b: string): number => {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const row = [i];
        for (let j = 1; j <= b.length; j++) {
            row[j] = Math.min(
                prev[j]! + 1,
                row[j - 1]! + 1,
                prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
            );
        }
        prev = row;
    }
    return prev[b.length]!;
};

// Speech recognition spells a made-up word loosely ("Clanka", "Klanker"), so
// words compare one by one with a third of each word's letters allowed to
// differ. Over a whole phrase that allowance would let "hey claude stop" pass
// for "hey clanker stop". Only where it split or joined words do the phrases
// compare with spaces dropped, a quarter of the letters allowed to differ.
const similar = (words: readonly string[], phrase: Phrase): boolean => {
    if (words.length === phrase.length) {
        return phrase.every((word, i) => distance(words[i]!, word) <= Math.floor(word.length / 3));
    }
    const target = phrase.join("");
    return distance(words.join(""), target) <= Math.floor(target.length / 4);
};

interface Span {
    readonly start: number;
    readonly end: number;
}

const findPhrase = (words: readonly string[], phrases: readonly Phrase[]): Span | null => {
    for (let start = 0; start < words.length; start++) {
        for (const phrase of phrases) {
            for (const size of [phrase.length, phrase.length - 1, phrase.length + 1]) {
                if (size < 1 || start + size > words.length) continue;
                if (similar(words.slice(start, start + size), phrase)) {
                    return { start, end: start + size };
                }
            }
        }
    }
    return null;
};

const isWhole = (words: readonly string[], phrases: readonly Phrase[]): boolean =>
    words.length > 0 && phrases.some((phrase) => similar(words, phrase));

// Where a trailing stop phrase starts, or null.
const stopAt = (words: readonly string[], phrases: readonly Phrase[]): number | null => {
    for (const phrase of phrases) {
        for (const size of [phrase.length, phrase.length - 1, phrase.length + 1]) {
            if (size < 1 || size > words.length) continue;
            if (similar(words.slice(words.length - size), phrase)) return words.length - size;
        }
    }
    return null;
};

interface Token {
    readonly raw: string;
    readonly norm: string;
}

const tokensOf = (text: string): readonly Token[] =>
    text
        .split(/\s+/)
        .map((raw) => ({ raw, norm: norm(raw) }))
        .filter((token) => token.norm.length > 0);

const normsOf = (tokens: readonly Token[]): readonly string[] => tokens.map((t) => t.norm);

const textOf = (tokens: readonly Token[]): string =>
    tokens
        .map((t) => t.raw)
        .join(" ")
        .replace(/[\s,;:–—-]+$/u, "");

export type WakeEvent =
    | { readonly kind: "woke" }
    | { readonly kind: "heard"; readonly text: string }
    | { readonly kind: "send"; readonly text: string }
    // Woke, then nothing was said.
    | { readonly kind: "empty" }
    | { readonly kind: "cancel" };

interface Capture {
    // The segment the wake phrase is in, and where in it the phrase starts and ends.
    readonly index: number;
    wakeStart: number;
    offset: number;
    text: string;
    changedAt: number;
}

// Follows the live transcription (src/voice/stream.ts): finished phrases plus
// the one in progress, which is decoded again on every frame. Waits for a wake
// phrase, then gathers what follows it until the words stop changing for
// `silenceMs`, a stop phrase ends a finished phrase, or a finished phrase is a
// cancel phrase as a whole.
export class WakeMachine {
    // Segments before this one have been looked at and are never read again.
    private base = 0;
    private capture: Capture | null = null;
    private sentences: readonly string[] = [];
    private partial = "";

    constructor(private readonly settings: WakeSettings) {}

    get capturing(): boolean {
        return this.capture !== null;
    }

    frame(frame: Frame, now: number): readonly WakeEvent[] {
        this.sentences = frame.sentences;
        this.partial = frame.partial;
        const events: WakeEvent[] = [];
        if (this.capture === null) this.look(now, events);
        if (this.capture !== null) this.follow(now, events);
        return events;
    }

    // Sends once the words have not changed for the silence.
    tick(now: number): readonly WakeEvent[] {
        const capture = this.capture;
        if (capture === null || now - capture.changedAt < this.settings.silenceMs) return [];
        return [this.end(capture.text)];
    }

    // Drops what is being gathered; nothing heard so far wakes it again.
    cancelCapture(): void {
        this.capture = null;
        this.base = this.seen();
    }

    // Someone else had the microphone (a Space hold): the first `seen`
    // segments were theirs.
    interrupted(seen: number): void {
        this.capture = null;
        this.base = seen;
    }

    private seen(): number {
        return this.sentences.length + (this.partial === "" ? 0 : 1);
    }

    private segments(): readonly string[] {
        return this.partial === "" ? this.sentences : [...this.sentences, this.partial];
    }

    private look(now: number, events: WakeEvent[]): void {
        const segments = this.segments();
        for (let i = this.base; i < segments.length; i++) {
            const words = normsOf(tokensOf(segments[i]!));
            const closed = i < this.sentences.length;
            if (closed && isWhole(words, this.settings.cancel)) {
                events.push({ kind: "cancel" });
                this.base = i + 1;
                continue;
            }
            const hit = findPhrase(words, this.settings.wake);
            if (hit !== null) {
                this.capture = {
                    index: i,
                    wakeStart: hit.start,
                    offset: hit.end,
                    text: "",
                    changedAt: now,
                };
                events.push({ kind: "woke" });
                return;
            }
            if (closed) this.base = i + 1;
        }
    }

    private follow(now: number, events: WakeEvent[]): void {
        const capture = this.capture!;
        const segments = this.segments();
        const first = tokensOf(segments[capture.index] ?? "");
        const hit = findPhrase(normsOf(first), this.settings.wake);
        if (hit !== null) {
            capture.wakeStart = hit.start;
            capture.offset = hit.end;
        }
        const later = segments.slice(capture.index + 1);
        const captured = [...first.slice(capture.offset), ...later.flatMap(tokensOf)];

        if (this.partial === "") {
            const utterance = normsOf([
                ...first.slice(capture.wakeStart),
                ...later.flatMap(tokensOf),
            ]);
            const cancelled =
                isWhole(utterance, this.settings.cancel) ||
                later.some((segment) => isWhole(normsOf(tokensOf(segment)), this.settings.cancel));
            if (cancelled) {
                this.end("");
                events.push({ kind: "cancel" });
                return;
            }
            const cut = stopAt(normsOf(captured), this.settings.stop);
            if (cut !== null) {
                events.push(this.end(textOf(captured.slice(0, cut))));
                return;
            }
        }

        const text = textOf(captured);
        if (text !== capture.text) {
            capture.text = text;
            capture.changedAt = now;
            events.push({ kind: "heard", text });
        }
    }

    private end(text: string): WakeEvent {
        this.capture = null;
        this.base = this.seen();
        return text.length > 0 ? { kind: "send", text } : { kind: "empty" };
    }
}
