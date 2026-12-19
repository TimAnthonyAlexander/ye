export interface Match {
    readonly start: number;
    readonly end: number;
}

// How old_string was found. Anything but "exact" is reported back to the
// model, because the replacement then lands on text it did not quote verbatim.
export type MatchTier = "exact" | "line-endings" | "quotes";

export interface MatchResult {
    readonly tier: MatchTier;
    readonly matches: readonly Match[];
    readonly replacementFor: (match: Match) => string;
}

const CRLF = "\r\n";

const CURLY_DOUBLE = /[\u201c\u201d]/;
const CURLY_SINGLE = /[\u2018\u2019]/;

// Only curly quotes are read as straight ones, as Claude Code does. Each is
// one UTF-16 unit for one, so a match keeps old_string's length and offsets.
const straightQuotes = (text: string): string =>
    text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');

// Read-only lookups (the miss hint) may be looser: they never write.
const normalize = (text: string): string =>
    straightQuotes(text)
        .replace(/[\u2010-\u2015\u2212]/g, "-")
        .replace(/[\u00a0\u2002-\u200a\u202f\u205f\u3000]/g, " ");

const occurrences = (text: string, needle: string): Match[] => {
    const found: Match[] = [];
    for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + needle.length)) {
        found.push({ start: i, end: i + needle.length });
    }
    return found;
};

// The line ending the region uses, so a replacement written with \n keeps a
// CRLF file CRLF. A region with no line break takes the file's majority.
const endingOf = (region: string, file: string): string => {
    const text = region.includes("\n") ? region : file;
    const crlf = text.split(CRLF).length - 1;
    const lf = text.split("\n").length - 1 - crlf;
    return crlf > lf ? CRLF : "\n";
};

const opensAfter = (prev: string | undefined): boolean =>
    prev === undefined || /[\s([{\u2013\u2014]/.test(prev);

// Claude Code's rule: a quote opens after whitespace or opening punctuation,
// and a single quote between two letters is an apostrophe.
const curl = (text: string, before: string | undefined, kind: "double" | "single"): string => {
    const straight = kind === "double" ? '"' : "'";
    let out = "";
    for (let i = 0; i < text.length; i++) {
        const c = text[i]!;
        if (c !== straight) {
            out += c;
            continue;
        }
        const prev = i === 0 ? before : text[i - 1];
        const next = text[i + 1];
        const apostrophe =
            kind === "single" &&
            prev !== undefined &&
            /\p{L}/u.test(prev) &&
            next !== undefined &&
            /\p{L}/u.test(next);
        const open = !apostrophe && opensAfter(prev);
        out += kind === "double" ? (open ? "\u201c" : "\u201d") : open ? "\u2018" : "\u2019";
    }
    return out;
};

// The region is the matched text, equal to search once curly quotes read as
// straight. Where new_string keeps old_string's start and end, the file's own
// characters stay. Between them goes new_string as written, its straight
// quotes curled only where the text it replaces used curly ones of that kind
// and no straight ones: a new line of code keeps its delimiters.
const rewrite = (region: string, search: string, replacement: string): string => {
    if (region === search) return replacement;
    let p = 0;
    while (p < search.length && p < replacement.length && search[p] === replacement[p]) p++;
    let s = 0;
    while (
        s < search.length - p &&
        s < replacement.length - p &&
        search[search.length - 1 - s] === replacement[replacement.length - 1 - s]
    ) {
        s++;
    }
    const replaced = region.slice(p, region.length - s);
    let middle = replacement.slice(p, replacement.length - s);
    const before = p > 0 ? region[p - 1] : undefined;
    if (CURLY_DOUBLE.test(replaced) && !replaced.includes('"')) {
        middle = curl(middle, before, "double");
    }
    if (CURLY_SINGLE.test(replaced) && !replaced.includes("'")) {
        middle = curl(middle, before, "single");
    }
    return region.slice(0, p) + middle + region.slice(region.length - s);
};

export const findMatches = (source: string, oldString: string, newString: string): MatchResult => {
    const exact = occurrences(source, oldString);
    if (exact.length > 0 || oldString.replaceAll("\r", "") === newString.replaceAll("\r", "")) {
        // An edit that only changes \r asks for exact bytes, so it gets no
        // forgiving tier that would quietly undo the ending it wants.
        return { tier: "exact", matches: exact, replacementFor: () => newString };
    }

    // Read shows the file split on \n, so the model quotes CRLF lines with LF.
    // Matching runs on that LF view and maps offsets back to the source.
    const hasCrlf = source.includes(CRLF);
    const view = hasCrlf ? source.replaceAll(CRLF, "\n") : source;
    const search = oldString.replaceAll(CRLF, "\n");
    const replacement = newString.replaceAll(CRLF, "\n");

    let tier: MatchTier = "line-endings";
    let found = hasCrlf ? occurrences(view, search) : [];
    if (found.length === 0) {
        tier = "quotes";
        found = occurrences(straightQuotes(view), straightQuotes(search));
    }
    if (!hasCrlf) {
        return {
            tier,
            matches: found,
            replacementFor: (m) => rewrite(source.slice(m.start, m.end), search, replacement),
        };
    }

    // A view offset sits after every \r removed before it.
    const removed: number[] = [];
    let index = 0;
    for (let i = source.indexOf(CRLF); i !== -1; i = source.indexOf(CRLF, i + 2)) {
        removed.push(i - index);
        index += 1;
    }
    const before = (offset: number): number => {
        let lo = 0;
        let hi = removed.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (removed[mid]! < offset) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    };
    const matches = found.map((m) => ({
        start: m.start + before(m.start),
        end: m.end + before(m.end),
    }));
    return {
        tier,
        matches,
        replacementFor: (m) => {
            const region = source.slice(m.start, m.end);
            const ending = endingOf(region, source);
            const text = rewrite(region.replaceAll(CRLF, "\n"), search, replacement);
            return ending === "\n" ? text : text.replaceAll("\n", ending);
        },
    };
};

export const applyMatches = (
    source: string,
    matches: readonly Match[],
    replacementFor: (match: Match) => string,
): string => {
    let out = "";
    let from = 0;
    for (const m of matches) {
        out += source.slice(from, m.start) + replacementFor(m);
        from = m.end;
    }
    return out + source.slice(from);
};

export const lineColOf = (source: string, offset: number): string => {
    const upTo = source.slice(0, offset);
    const line = upTo.split("\n").length;
    return `${line}:${offset - (upTo.lastIndexOf("\n") + 1) + 1}`;
};

const HINT_LINES = 12;
const HINT_LINE_CHARS = 200;
const MIN_APPLIED_CHARS = 20;
const MAX_SIMILARITY_LINES = 5000;

const numbered = (lines: readonly string[], from: number, to: number): string[] =>
    lines.slice(from, to).map((line, i) => {
        const text = line.length > HINT_LINE_CHARS ? `${line.slice(0, HINT_LINE_CHARS)}…` : line;
        return `${from + i + 1}\t${text}`;
    });

const wordsOf = (text: string): string[] =>
    normalize(text).match(/[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]/gu) ?? [];

// Share of old_string's words (as a multiset) found in the candidate.
const overlap = (want: readonly string[], have: readonly string[]): number => {
    const pool = new Map<string, number>();
    for (const w of have) pool.set(w, (pool.get(w) ?? 0) + 1);
    let hits = 0;
    for (const w of want) {
        const n = pool.get(w) ?? 0;
        if (n > 0) {
            hits += 1;
            pool.set(w, n - 1);
        }
    }
    return want.length === 0 ? 0 : hits / want.length;
};

// No line of old_string matches a file line exactly, as when one word in a
// single line differs. The window of as many lines that shares most of its
// words is shown when it shares at least two thirds of them.
const similarLines = (lines: readonly string[], search: readonly string[]): string | null => {
    if (lines.length > MAX_SIMILARITY_LINES) return null;
    const span = Math.min(search.length, HINT_LINES);
    const want = wordsOf(search.join("\n"));
    if (want.length < 3) return null;
    let best = -1;
    let score = 0;
    for (let i = 0; i + span <= lines.length; i++) {
        const s = overlap(want, wordsOf(lines.slice(i, i + span).join("\n")));
        if (s > score) [best, score] = [i, s];
    }
    if (best < 0 || score < 2 / 3) return null;
    return ["The closest lines in the file:", ...numbered(lines, best, best + span)].join("\n");
};

// What to show for an old_string that matched nothing, so the next attempt can
// succeed without a re-Read: new_string is already there (the edit was applied
// earlier), or the lines nearest old_string, numbered like Read. Each line of
// old_string that matches a file line, ignoring all whitespace, votes for where
// old_string starts; at least half must agree.
export const missHint = (source: string, oldString: string, newString: string): string | null => {
    const view = source.replaceAll(CRLF, "\n");
    const replacement = newString.replaceAll(CRLF, "\n");
    if (
        replacement.trim().length >= MIN_APPLIED_CHARS &&
        normalize(view).includes(normalize(replacement))
    ) {
        return "new_string is already in the file, so this edit may already be applied. Re-Read the file before editing again.";
    }

    const key = (line: string): string => normalize(line).replace(/\s+/g, " ").trim();
    const distinct = (line: string): boolean => /[\p{L}\p{N}]/u.test(line);
    const lines = view.split("\n");
    const search = oldString.replaceAll(CRLF, "\n").split("\n");

    const positions = new Map<string, number[]>();
    lines.forEach((line, i) => {
        const k = key(line);
        if (!distinct(k)) return;
        const at = positions.get(k);
        if (at) at.push(i);
        else positions.set(k, [i]);
    });

    const votes = new Map<number, number>();
    let wanted = 0;
    search.forEach((line, offset) => {
        const k = key(line);
        if (!distinct(k)) return;
        wanted += 1;
        for (const i of positions.get(k) ?? [])
            votes.set(i - offset, (votes.get(i - offset) ?? 0) + 1);
    });
    let start = 0;
    let count = 0;
    for (const [s, c] of votes) {
        if (c > count) [start, count] = [s, c];
    }
    if (count === 0 || count * 2 < wanted) return similarLines(lines, search);

    const matched = search.flatMap((line, offset) => {
        const k = key(line);
        const i = start + offset;
        return k !== "" && i >= 0 && i < lines.length && key(lines[i]!) === k ? [i] : [];
    });
    const from = matched[0]!;
    const to = Math.min(matched[matched.length - 1]! + 1, from + HINT_LINES);
    return ["The closest lines in the file:", ...numbered(lines, from, to)].join("\n");
};
