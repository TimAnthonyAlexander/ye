export interface DiffSpan {
    readonly text: string;
    readonly changed: boolean;
}

// Below this share of common tokens a pair is a rewrite, not an edit: marking
// its differences would light up nearly every word, so it stays whole-line.
export const MIN_SIMILARITY = 0.4;

// The token LCS is quadratic; past this a line is minified code or data, where
// word marks would be noise anyway.
const MAX_TOKENS = 400;
// Unequal runs are aligned by a DP over every del/add pair, each pair costing a
// token LCS. Long runs are block rewrites and get whole-line marks.
const MAX_RUN = 40;

const TOKEN = /[\p{L}_$][\p{L}\p{N}_$]*|\p{N}+|\s+|./gsu;

export const tokenize = (line: string): readonly string[] => line.match(TOKEN) ?? [];

const isSpace = (token: string): boolean => /^\s+$/.test(token);

// Flags each token of `a` and `b` that is part of their longest common
// subsequence.
const commonTokens = (
    a: readonly string[],
    b: readonly string[],
): { readonly inA: readonly boolean[]; readonly inB: readonly boolean[] } => {
    const m = a.length;
    const n = b.length;
    const w = n + 1;
    const dp = new Uint16Array((m + 1) * w);
    for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
            dp[i * w + j] =
                a[i] === b[j]
                    ? (dp[(i + 1) * w + j + 1] ?? 0) + 1
                    : Math.max(dp[(i + 1) * w + j] ?? 0, dp[i * w + j + 1] ?? 0);
        }
    }
    const inA = new Array<boolean>(m).fill(false);
    const inB = new Array<boolean>(n).fill(false);
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
        if (a[i] === b[j]) {
            inA[i] = true;
            inB[j] = true;
            i++;
            j++;
        } else if ((dp[(i + 1) * w + j] ?? 0) >= (dp[i * w + j + 1] ?? 0)) {
            i++;
        } else {
            j++;
        }
    }
    return { inA, inB };
};

const countWords = (tokens: readonly string[], keep: readonly boolean[] | null): number => {
    let n = 0;
    for (let i = 0; i < tokens.length; i++) {
        if (!isSpace(tokens[i]!) && (keep === null || keep[i])) n++;
    }
    return n;
};

// Dice coefficient over the non-whitespace tokens: indentation alone must not
// make two unrelated lines look alike.
const similarityOf = (
    a: readonly string[],
    b: readonly string[],
    inA: readonly boolean[],
    inB: readonly boolean[],
): number => {
    const total = countWords(a, null) + countWords(b, null);
    if (total === 0) return 1;
    return (countWords(a, inA) + countWords(b, inB)) / total;
};

// Merges a token run into spans of equal `changed`. An unchanged whitespace
// token between two changed ones joins them, so `foo bar` → `baz qux` marks one
// block instead of two islands around an unmarked space.
const toSpans = (tokens: readonly string[], common: readonly boolean[]): readonly DiffSpan[] => {
    const changed = common.map((c) => !c);
    for (let i = 1; i < tokens.length - 1; i++) {
        if (!changed[i] && isSpace(tokens[i]!) && changed[i - 1] && changed[i + 1]) {
            changed[i] = true;
        }
    }
    const spans: { text: string; changed: boolean }[] = [];
    for (let i = 0; i < tokens.length; i++) {
        const last = spans[spans.length - 1];
        if (last !== undefined && last.changed === changed[i]) {
            last.text += tokens[i]!;
        } else {
            spans.push({ text: tokens[i]!, changed: changed[i]! });
        }
    }
    return spans;
};

export interface LinePairDiff {
    readonly similarity: number;
    readonly del: readonly DiffSpan[];
    readonly add: readonly DiffSpan[];
}

// Word-level diff of one removed line against the line that replaced it, or
// null when the two are too far apart to be worth marking.
export const diffLinePair = (oldLine: string, newLine: string): LinePairDiff | null => {
    const a = tokenize(oldLine);
    const b = tokenize(newLine);
    if (a.length > MAX_TOKENS || b.length > MAX_TOKENS) return null;
    const { inA, inB } = commonTokens(a, b);
    const similarity = similarityOf(a, b, inA, inB);
    if (similarity < MIN_SIMILARITY) return null;
    return { similarity, del: toSpans(a, inA), add: toSpans(b, inB) };
};

export interface RunPair {
    readonly del: number;
    readonly add: number;
    readonly diff: LinePairDiff;
}

// Pairs a run of removed lines with the run of added lines that follows it.
// Equal runs pair by position; unequal runs are aligned by a DP that maximises
// total similarity without crossing pairs, so an inserted line between two
// edited ones doesn't shift every pairing by one. Unpaired lines stay
// whole-line.
export const pairRuns = (dels: readonly string[], adds: readonly string[]): readonly RunPair[] => {
    if (dels.length === 0 || adds.length === 0) return [];
    if (dels.length === adds.length) {
        const pairs: RunPair[] = [];
        for (let i = 0; i < dels.length; i++) {
            const diff = diffLinePair(dels[i]!, adds[i]!);
            if (diff !== null) pairs.push({ del: i, add: i, diff });
        }
        return pairs;
    }
    if (dels.length > MAX_RUN || adds.length > MAX_RUN) return [];

    const m = dels.length;
    const n = adds.length;
    const cell = (i: number, j: number): LinePairDiff | null => diffLinePair(dels[i]!, adds[j]!);
    const diffs: (LinePairDiff | null)[][] = dels.map((_, i) => adds.map((_, j) => cell(i, j)));
    const score: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
            const d = diffs[i]![j];
            const take = d === null || d === undefined ? -1 : d.similarity + score[i + 1]![j + 1]!;
            score[i]![j] = Math.max(take, score[i + 1]![j]!, score[i]![j + 1]!);
        }
    }
    const pairs: RunPair[] = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
        const d = diffs[i]![j];
        if (
            d !== null &&
            d !== undefined &&
            score[i]![j] === d.similarity + score[i + 1]![j + 1]!
        ) {
            pairs.push({ del: i, add: j, diff: d });
            i++;
            j++;
        } else if (score[i]![j] === score[i + 1]![j]) {
            i++;
        } else {
            j++;
        }
    }
    return pairs;
};
