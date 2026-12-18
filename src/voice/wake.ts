import type { VoiceConfig } from "../config/types.ts";
import type { Frame } from "./frames.ts";

export const DEFAULT_WAKE_PHRASES = "hey clanker";
export const DEFAULT_SILENCE_SECONDS = 2.2;
const CANCEL_WORDS = ["stop", "stop please", "cancel"];
const CLEAR_WORDS = ["clear the chat", "clear chat", "new chat"];

const afterWake = (voice: VoiceConfig | undefined, words: readonly string[]): string =>
    (voice?.wakePhrases ?? DEFAULT_WAKE_PHRASES)
        .split(",")
        .map((phrase) => phrase.trim())
        .filter((phrase) => phrase.length > 0)
        .flatMap((phrase) => words.map((word) => `${phrase} ${word}`))
        .join(", ");

// Unset cancel and clear phrases follow the wake phrases.
export const cancelPhrasesOf = (voice: VoiceConfig | undefined): string =>
    voice?.cancelPhrases ?? afterWake(voice, CANCEL_WORDS);

export const clearPhrasesOf = (voice: VoiceConfig | undefined): string =>
    voice?.clearPhrases ?? afterWake(voice, CLEAR_WORDS);

export const talkPhrasesOf = (voice: VoiceConfig | undefined): string =>
    voice?.talkPhrases ?? afterWake(voice, ["talk to me"]);

type Phrase = readonly string[];

export interface WakeSettings {
    readonly wake: readonly Phrase[];
    // How the recognizer heard the wake phrase in the user's voice; matched
    // tighter than the wake phrases (see findAlias).
    readonly aliases: readonly Phrase[];
    // Wake phrases that also ask for the reply to be read aloud; empty while
    // spoken replies are off.
    readonly talk: readonly Phrase[];
    readonly stop: readonly Phrase[];
    readonly cancel: readonly Phrase[];
    readonly clear: readonly Phrase[];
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

const startsWith = (phrase: Phrase, prefix: Phrase): boolean =>
    prefix.length <= phrase.length && prefix.every((word, i) => phrase[i] === word);

// "hey kleinker stop" has to cancel like "hey clanker stop": a phrase that
// opens with a wake phrase gets a copy opening with each alias.
export const withAliases = (
    phrases: readonly Phrase[],
    wake: readonly Phrase[],
    aliases: readonly Phrase[],
): readonly Phrase[] =>
    phrases.flatMap((phrase) => {
        const prefix = wake.find((w) => startsWith(phrase, w));
        if (prefix === undefined) return [phrase];
        const tail = phrase.slice(prefix.length);
        return [phrase, ...aliases.map((alias) => [...alias, ...tail])];
    });

export const wakeSettings = (voice: VoiceConfig | undefined, speech = false): WakeSettings => {
    const wakeText = voice?.wakePhrases ?? DEFAULT_WAKE_PHRASES;
    const parsed = parsePhrases(wakeText);
    const wake = parsed.length > 0 ? parsed : parsePhrases(DEFAULT_WAKE_PHRASES);
    const aliases = parsePhrases(voice?.wakeAliases);
    const aliased = (text: string): readonly Phrase[] =>
        withAliases(parsePhrases(text), wake, aliases);
    return {
        wake,
        aliases,
        talk: speech ? aliased(talkPhrasesOf(voice)) : [],
        stop: parsePhrases(voice?.stopPhrases),
        cancel: aliased(cancelPhrasesOf(voice)),
        clear: aliased(clearPhrasesOf(voice)),
        silenceMs: (voice?.silenceSeconds ?? DEFAULT_SILENCE_SECONDS) * 1000,
        sound: voice?.wakeSound ?? true,
        label: parsed.length > 0 ? wakeText.split(",")[0]!.trim() : DEFAULT_WAKE_PHRASES,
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

// `joined`: also try one word fewer, for two words heard as one ("heyclanker").
const findPhrase = (
    words: readonly string[],
    phrases: readonly Phrase[],
    joined = true,
): Span | null => {
    for (let start = 0; start < words.length; start++) {
        for (const phrase of phrases) {
            const sizes = joined
                ? [phrase.length, phrase.length - 1, phrase.length + 1]
                : [phrase.length, phrase.length + 1];
            for (const size of sizes) {
                if (size < 1 || start + size > words.length) continue;
                if (similar(words.slice(start, start + size), phrase)) {
                    return { start, end: start + size };
                }
            }
        }
    }
    return null;
};

// An alias is a spelling the recognizer already produced, so it needs little
// slack, and the third a wake phrase gets made "linker" pass for "ek linker"
// and "headline" for "headlinker". Spaces are dropped, since the recognizer
// splits and joins these words freely, and one letter in six may differ.
const findAlias = (words: readonly string[], aliases: readonly Phrase[]): Span | null => {
    for (let start = 0; start < words.length; start++) {
        for (const alias of aliases) {
            const target = alias.join("");
            for (const size of [alias.length, alias.length - 1, alias.length + 1]) {
                if (size < 1 || start + size > words.length) continue;
                const heard = words.slice(start, start + size).join("");
                if (distance(heard, target) <= Math.floor(target.length / 6)) {
                    return { start, end: start + size };
                }
            }
        }
    }
    return null;
};

const findWake = (words: readonly string[], settings: WakeSettings): Span | null =>
    findPhrase(words, settings.wake) ?? findAlias(words, settings.aliases);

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

export interface WakeCheck {
    // How many times a wake phrase is in the text.
    readonly hits: number;
    // On a miss, the words that came closest and how many letters they are off.
    readonly closest: { readonly words: string; readonly off: number } | null;
}

const closestTo = (words: readonly string[], phrases: readonly Phrase[]): WakeCheck["closest"] => {
    let best: WakeCheck["closest"] = null;
    for (const phrase of phrases) {
        const target = phrase.join("");
        for (const size of [phrase.length, phrase.length - 1, phrase.length + 1]) {
            for (let start = 0; size >= 1 && start + size <= words.length; start++) {
                const window = words.slice(start, start + size);
                const off = distance(window.join(""), target);
                if (best === null || off < best.off) best = { words: window.join(" "), off };
            }
        }
    }
    return best;
};

// For /voice-always test: what the matcher makes of one finished phrase.
export const checkWake = (text: string, settings: WakeSettings): WakeCheck => {
    const words = normsOf(tokensOf(text));
    let hits = 0;
    let rest = words;
    for (;;) {
        const hit = findWake(rest, settings);
        if (hit === null) break;
        hits += 1;
        rest = rest.slice(hit.end);
    }
    return { hits, closest: hits > 0 ? null : closestTo(words, settings.wake) };
};

export type WakeEvent =
    | { readonly kind: "woke" }
    // `talk`: woken by a talk phrase, so the reply is to be read aloud.
    | { readonly kind: "heard"; readonly text: string; readonly talk: boolean }
    | { readonly kind: "send"; readonly text: string; readonly talk: boolean }
    // Woke, then nothing was said.
    | { readonly kind: "empty" }
    | { readonly kind: "cancel" }
    | { readonly kind: "clear" }
    // The wake phrase was heard while a reply was read aloud: stop reading.
    | { readonly kind: "interrupt" };

type Command = "cancel" | "clear";

interface Capture {
    // The segment the wake phrase is in, and where in it the phrase starts and ends.
    readonly index: number;
    // Words of that segment from before the last reset, never read as the wake phrase.
    readonly floor: number;
    wakeStart: number;
    offset: number;
    // Once heard, a talk phrase stays: the open phrase is decoded again on
    // every frame, and one decode spelling it differently must not undo it.
    talk: boolean;
    // How many words the talk phrase took when it was heard.
    talkWords: number;
    text: string;
    changedAt: number;
}

interface WakeHit extends Span {
    readonly talk: boolean;
}

const shift = <T extends Span>(span: T, by: number): T => ({
    ...span,
    start: span.start + by,
    end: span.end + by,
});

const captureOf = (index: number, floor: number, hit: WakeHit, now: number): Capture => ({
    index,
    floor,
    wakeStart: hit.start,
    offset: hit.end,
    talk: hit.talk,
    talkWords: hit.talk ? hit.end - hit.start : 0,
    text: "",
    changedAt: now,
});

// Follows the live transcription (src/voice/stream.ts): finished phrases plus
// the one in progress, which is decoded again on every frame. Waits for a wake
// phrase, then gathers what follows it until the words stop changing for
// `silenceMs`, a stop phrase ends a finished phrase, or a finished phrase is a
// cancel or clear phrase as a whole. While muted (a reply is being read
// aloud), it only listens for a cancel or wake phrase.
export class WakeMachine {
    // Segments before this one have been looked at and are never read again.
    private base = 0;
    // Words at the start of segment `base` that were heard before the last
    // reset. The phrase in progress is kept, not its words so far: echo or
    // noise can hold it open for seconds, and skipping all of it swallowed a
    // wake phrase said right after a message or a reply read aloud.
    private skip = 0;
    private capture: Capture | null = null;
    private sentences: readonly string[] = [];
    private partial = "";
    private muted = false;

    constructor(private readonly settings: WakeSettings) {}

    get capturing(): boolean {
        return this.capture !== null;
    }

    frame(frame: Frame, now: number): readonly WakeEvent[] {
        this.sentences = frame.sentences;
        this.partial = frame.partial;
        const events: WakeEvent[] = [];
        if (this.muted) this.listenWhileMuted(now, events);
        else if (this.capture === null) this.look(now, events);
        if (this.capture !== null) this.follow(now, events);
        return events;
    }

    // Sends once the words have not changed for the silence.
    tick(now: number): readonly WakeEvent[] {
        const capture = this.capture;
        if (capture === null || now - capture.changedAt < this.settings.silenceMs) return [];
        return [this.end(capture.text, capture.talk)];
    }

    // The microphone hears the reply being read aloud. Muted, nothing but a
    // cancel or wake phrase is acted on, and none of it is read once unmuted.
    // A message the wake phrase started while muted is kept.
    mute(on: boolean): void {
        if (on === this.muted) return;
        this.muted = on;
        if (!on && this.capture !== null) return;
        this.capture = null;
        this.skipHeard();
    }

    // Drops what is being gathered; nothing heard so far wakes it again.
    cancelCapture(): void {
        this.capture = null;
        this.skipHeard();
    }

    // Someone else had the microphone (a Space hold): the first `seen`
    // segments were theirs.
    interrupted(seen: number): void {
        this.capture = null;
        this.base = seen;
        this.skip = 0;
    }

    private skipHeard(): void {
        this.base = this.sentences.length;
        this.skip = this.partial === "" ? 0 : tokensOf(this.partial).length;
    }

    private wordsFrom(i: number): readonly string[] {
        const words = normsOf(tokensOf(this.segments()[i] ?? ""));
        return i === this.base ? words.slice(this.skip) : words;
    }

    private moveBase(to: number): void {
        this.base = to;
        this.skip = 0;
    }

    private segments(): readonly string[] {
        return this.partial === "" ? this.sentences : [...this.sentences, this.partial];
    }

    private look(now: number, events: WakeEvent[]): void {
        const segments = this.segments();
        for (let i = this.base; i < segments.length; i++) {
            const floor = i === this.base ? this.skip : 0;
            const words = this.wordsFrom(i);
            const closed = i < this.sentences.length;
            const command = closed ? this.commandOf(words) : null;
            if (command !== null) {
                events.push({ kind: command });
                this.moveBase(i + 1);
                continue;
            }
            const hit = this.wakeHit(words);
            if (hit !== null) {
                this.capture = captureOf(i, floor, shift(hit, floor), now);
                events.push({ kind: "woke" });
                return;
            }
            if (closed) this.moveBase(i + 1);
        }
    }

    // A talk phrase holds a wake phrase, so it is looked for first. It must be
    // heard whole: with a word missing, "hey clanker talk to the database"
    // would pass for "hey clanker talk to me".
    private wakeHit(words: readonly string[]): WakeHit | null {
        const talk = findPhrase(words, this.settings.talk, false);
        if (talk !== null) return { ...talk, talk: true };
        const wake = findWake(words, this.settings);
        return wake === null ? null : { ...wake, talk: false };
    }

    // The speech and the user's voice land in the same transcript, so phrases
    // are looked for anywhere in a segment, not as the whole of it. A cancel
    // phrase stops the reading; a wake phrase stops it and starts a message.
    private listenWhileMuted(now: number, events: WakeEvent[]): void {
        const segments = this.segments();
        for (let i = this.base; i < segments.length; i++) {
            const floor = i === this.base ? this.skip : 0;
            const words = this.wordsFrom(i);
            if (findPhrase(words, this.settings.cancel) !== null) {
                events.push({ kind: "cancel" });
                this.skipHeard();
                return;
            }
            const hit = this.wakeHit(words);
            if (hit !== null) {
                this.muted = false;
                this.capture = captureOf(i, floor, shift(hit, floor), now);
                events.push({ kind: "interrupt" }, { kind: "woke" });
                return;
            }
            if (i < this.sentences.length) this.moveBase(i + 1);
        }
    }

    private follow(now: number, events: WakeEvent[]): void {
        const capture = this.capture!;
        const segments = this.segments();
        const first = tokensOf(segments[capture.index] ?? "");
        const found = this.wakeHit(normsOf(first).slice(capture.floor));
        const hit = found === null ? null : shift(found, capture.floor);
        if (hit !== null) {
            capture.wakeStart = hit.start;
            capture.offset = hit.end;
            if (hit.talk) {
                capture.talk = true;
                capture.talkWords = hit.end - hit.start;
            }
        }
        const later = segments.slice(capture.index + 1);
        const laterTokens = later.flatMap(tokensOf);
        // A pause after the wake phrase puts the rest of a talk phrase in the
        // next segment, so the talk phrase is also looked for across them.
        if (!capture.talk) {
            const words = normsOf([...first.slice(capture.wakeStart), ...laterTokens]);
            const talk = findPhrase(words, this.settings.talk, false);
            if (talk !== null && talk.start === 0) {
                capture.talk = true;
                capture.talkWords = talk.end;
            }
        }
        if (capture.talk) {
            // Where the phrase ends in this decode, which may have joined two
            // of its words; the word count it was first heard with otherwise.
            const words = normsOf([...first.slice(capture.wakeStart), ...laterTokens]);
            const here = findPhrase(words, this.settings.talk);
            capture.offset =
                capture.wakeStart +
                (here !== null && here.start === 0 ? here.end : capture.talkWords);
        }
        const all = [...first, ...laterTokens];
        const rest = all.slice(capture.offset);
        const captured = capture.talk ? rest.slice(this.talkLeftover(rest)) : rest;

        if (this.partial === "") {
            const utterance = normsOf(all.slice(capture.wakeStart));
            const command =
                this.commandOf(utterance) ??
                later
                    .map((segment) => this.commandOf(normsOf(tokensOf(segment))))
                    .find((found) => found !== null) ??
                null;
            if (command !== null) {
                this.end("");
                events.push({ kind: command });
                return;
            }
            const cut = stopAt(normsOf(captured), this.settings.stop);
            if (cut !== null) {
                events.push(this.end(textOf(captured.slice(0, cut)), capture.talk));
                return;
            }
        }

        const text = textOf(captured);
        if (text !== capture.text) {
            capture.text = text;
            capture.changedAt = now;
            events.push({ kind: "heard", text, talk: capture.talk });
        }
    }

    // A decode that matched the talk phrase short leaves its last words ("to
    // me") at the start of the message: how many to drop. Two words at least,
    // so a message that starts with "me" keeps it.
    private talkLeftover(tokens: readonly Token[]): number {
        const words = normsOf(tokens);
        for (const phrase of this.settings.talk) {
            for (let size = phrase.length - 1; size >= 2; size--) {
                if (size > words.length) continue;
                if (similar(words.slice(0, size), phrase.slice(-size))) return size;
            }
        }
        return 0;
    }

    private commandOf(words: readonly string[]): Command | null {
        if (isWhole(words, this.settings.cancel)) return "cancel";
        if (isWhole(words, this.settings.clear)) return "clear";
        return null;
    }

    private end(text: string, talk = false): WakeEvent {
        this.capture = null;
        this.skipHeard();
        return text.length > 0 ? { kind: "send", text, talk } : { kind: "empty" };
    }
}
