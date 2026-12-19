export interface Match {
    readonly start: number;
    readonly end: number;
}

// How old_string was found. Anything but "exact" is reported back to the
// model, because the replacement then lands on text it did not quote verbatim.
export type MatchTier = "exact" | "line-endings" | "unicode" | "trailing-whitespace";

export interface MatchResult {
    readonly tier: MatchTier;
    readonly matches: readonly Match[];
    readonly replacementFor: (match: Match) => string;
}

const CRLF = "\r\n";

// Every replacement is one UTF-16 unit for one, so offsets into the normalised
// text are offsets into the original.
const normalize = (text: string): string =>
    text
        .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
        .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
        .replace(/[\u2010-\u2015\u2212]/g, "-")
        .replace(/[\u00a0\u2002-\u200a\u202f\u205f\u3000]/g, " ");

const occurrences = (text: string, needle: string): Match[] => {
    const found: Match[] = [];
    for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + needle.length)) {
        found.push({ start: i, end: i + needle.length });
    }
    return found;
};

// Matches old_string line by line, ignoring trailing whitespace on each line
// and typographic variants. A match ends before the last line's newline unless
// old_string itself ended with one.
const lineOccurrences = (text: string, search: string): Match[] => {
    const trailingNewline = search.endsWith("\n");
    const wanted = search.split("\n");
    if (trailingNewline) wanted.pop();
    const key = (line: string): string => normalize(line.trimEnd());
    const wantedKeys = wanted.map(key);

    const starts: number[] = [0];
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
    const lineEnd = (n: number): number =>
        n + 1 < starts.length ? starts[n + 1]! - 1 : text.length;

    const found: Match[] = [];
    for (let n = 0; n + wanted.length <= starts.length; n++) {
        let ok = true;
        for (let k = 0; k < wanted.length && ok; k++) {
            ok = key(text.slice(starts[n + k]!, lineEnd(n + k))) === wantedKeys[k];
        }
        if (!ok) continue;
        const last = n + wanted.length - 1;
        const end = lineEnd(last);
        if (trailingNewline && end === text.length) continue;
        found.push({ start: starts[n]!, end: trailingNewline ? end + 1 : end });
        n = last;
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

const OPENS_AFTER = /[\s([{<>\u2013\u2014]/;

// Double quotes alternate, opening first. A single quote is also an
// apostrophe, so it opens only where a word cannot be going on.
const curlDouble = (text: string): string => {
    let open = true;
    return text.replace(/"/g, () => {
        const q = open ? "\u201c" : "\u201d";
        open = !open;
        return q;
    });
};

const curlSingle = (text: string): string =>
    text.replace(/'/g, (_, i: number) =>
        i === 0 || OPENS_AFTER.test(text[i - 1]!) ? "\u2018" : "\u2019",
    );

// When old_string matched only because curly quotes were read as straight
// ones, the model's straight quotes in new_string would quietly change the
// file's typography. Only a region that uses curly quotes of a kind and no
// straight ones is converted: in code, straight quotes are delimiters.
const keepCurlyQuotes = (replacement: string, region: string): string => {
    let out = replacement;
    if (/[\u201c\u201d]/.test(region) && !region.includes('"')) out = curlDouble(out);
    if (/[\u2018\u2019]/.test(region) && !region.includes("'")) out = curlSingle(out);
    return out;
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
        tier = "unicode";
        found = occurrences(normalize(view), normalize(search));
    }
    if (found.length === 0) {
        tier = "trailing-whitespace";
        found = lineOccurrences(view, search);
    }
    const quoted = (m: Match, text: string): string =>
        tier === "line-endings" ? text : keepCurlyQuotes(text, source.slice(m.start, m.end));
    if (!hasCrlf) {
        return { tier, matches: found, replacementFor: (m) => quoted(m, replacement) };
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
            const ending = endingOf(source.slice(m.start, m.end), source);
            const text = quoted(m, replacement);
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
