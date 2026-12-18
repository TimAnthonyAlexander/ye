import type { Message } from "../providers/types.ts";
import { parsePhrases } from "./wake.ts";

// How many times /voice-always train asks for the wake phrase.
export const TRAIN_TRIES = 15;

// A transcript as an alias: its words without punctuation, so a comma in it
// cannot split the comma-separated setting.
export const aliasText = (heard: string): string =>
    heard
        .split(/\s+/)
        .map((word) => word.replace(/[^\p{L}\p{N}'-]/gu, ""))
        .filter((word) => word.length > 0)
        .join(" ");

const key = (text: string): string => (parsePhrases(text)[0] ?? []).join(" ");

// The misses worth asking about: each spelling once, in the order heard.
export const aliasCandidates = (misses: readonly string[], known: string | undefined): string[] => {
    const seen = new Set(parsePhrases(known).map((phrase) => phrase.join(" ")));
    const out: string[] = [];
    for (const heard of misses) {
        const text = aliasText(heard);
        const k = key(text);
        if (k.length === 0 || seen.has(k)) continue;
        seen.add(k);
        out.push(text);
    }
    return out;
};

const SYSTEM = [
    "You pick wake-phrase aliases for a voice assistant that listens all the time.",
    "The user said their wake phrase again and again; a speech recognizer wrote down what it heard each time. You get the ones that did not already match the phrase.",
    "Keep a transcript when it is plausibly the wake phrase misheard in this user's voice and would rarely come up in ordinary speech, so matching it later wakes the assistant when the user meant to and almost never otherwise.",
    "Drop it when it is cut off or too short to be safe (one short word), or when it is a common word or everyday phrase someone could say in conversation or that a reply read aloud could contain.",
    'Answer with JSON only: {"keep": [numbers of the transcripts to keep]}.',
].join("\n");

export const aliasMessages = (wake: string, candidates: readonly string[]): Message[] => [
    { role: "system", content: SYSTEM },
    {
        role: "user",
        content: [
            `Wake phrase: "${wake}"`,
            "Transcripts:",
            ...candidates.map((text, i) => `${i + 1}. ${text}`),
        ].join("\n"),
    },
];

// The transcripts the answer keeps; null when the answer is not the JSON asked for.
export const parseKept = (raw: string, candidates: readonly string[]): string[] | null => {
    const json = /\{[\s\S]*\}/.exec(raw)?.[0];
    if (json === undefined) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(json);
    } catch {
        return null;
    }
    const keep = (parsed as { keep?: unknown }).keep;
    if (!Array.isArray(keep)) return null;
    const picked = new Set<number>();
    for (const n of keep) {
        if (typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= candidates.length) {
            picked.add(n - 1);
        }
    }
    return candidates.filter((_, i) => picked.has(i));
};

export const mergeAliases = (existing: string | undefined, added: readonly string[]): string => {
    const all = [
        ...(existing ?? "")
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s.length > 0),
        ...added,
    ];
    const seen = new Set<string>();
    return all
        .filter((text) => {
            const k = key(text);
            if (k.length === 0 || seen.has(k)) return false;
            seen.add(k);
            return true;
        })
        .join(", ");
};
