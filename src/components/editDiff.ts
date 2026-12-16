// Line-level diff for the Edit tool's UI rendering: changed lines plus a few
// lines of unchanged context, with longer unchanged runs collapsed into a `gap`
// marker, and changed words marked inside paired del/add lines. Purely
// cosmetic — the file edit itself is exact-string replace.

import { countOps, lineOps } from "../diff/lineOps.ts";
import { pairRuns, type DiffSpan } from "./wordDiff.ts";

const DEFAULT_CONTEXT = 3;
export const DEFAULT_MAX_LINES = 20;

export type DiffSegmentType = "eq" | "del" | "add" | "gap";

export interface DiffSegment {
    readonly type: DiffSegmentType;
    readonly line: string;
    // Set on a del/add line paired with its counterpart: the line split into
    // runs, `changed` on the words that differ. Absent means whole-line.
    readonly spans?: readonly DiffSpan[];
}

export interface EditDiff {
    readonly segments: readonly DiffSegment[];
    readonly truncated: boolean;
    // Rows cut by the caps. The count the `… N more lines` marker shows.
    readonly hidden: number;
    // Counted from the whole diff, before any context collapsing or capping.
    readonly added: number;
    readonly removed: number;
}

export interface ComputeDiffOptions {
    readonly context?: number;
    readonly maxLines?: number;
    readonly maxChars?: number;
}

export const gapMarker = (count: number): DiffSegment => ({
    type: "gap",
    line: `… ${count} unchanged line${count === 1 ? "" : "s"}`,
});

const withSpans = (segments: readonly DiffSegment[]): readonly DiffSegment[] => {
    const out = [...segments];
    let i = 0;
    while (i < out.length) {
        if (out[i]!.type !== "del") {
            i++;
            continue;
        }
        const delStart = i;
        while (i < out.length && out[i]!.type === "del") i++;
        const addStart = i;
        while (i < out.length && out[i]!.type === "add") i++;
        const dels = out.slice(delStart, addStart).map((s) => s.line);
        const adds = out.slice(addStart, i).map((s) => s.line);
        for (const pair of pairRuns(dels, adds)) {
            const d = delStart + pair.del;
            const a = addStart + pair.add;
            out[d] = { ...out[d]!, spans: pair.diff.del };
            out[a] = { ...out[a]!, spans: pair.diff.add };
        }
    }
    return out;
};

const capSegments = (
    segments: readonly DiffSegment[],
    maxLines: number,
    maxChars: number,
): readonly DiffSegment[] => {
    let chars = 0;
    let n = 0;
    while (n < segments.length && n < maxLines) {
        chars += segments[n]!.line.length;
        if (n > 0 && chars > maxChars) break;
        n++;
    }
    return n === segments.length ? segments : segments.slice(0, n);
};

export const computeEditDiff = (
    oldStr: string,
    newStr: string,
    opts: ComputeDiffOptions = {},
): EditDiff => {
    const context = opts.context ?? DEFAULT_CONTEXT;
    const maxLines = opts.maxLines ?? DEFAULT_MAX_LINES;
    const maxChars = opts.maxChars ?? Number.POSITIVE_INFINITY;
    const ops = lineOps(oldStr.split("\n"), newStr.split("\n"));
    const { added, removed } = countOps(ops);

    const keep = new Array<boolean>(ops.length).fill(false);
    for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        if (op === undefined || op.type === "eq") continue;
        const lo = Math.max(0, i - context);
        const hi = Math.min(ops.length - 1, i + context);
        for (let k = lo; k <= hi; k++) keep[k] = true;
    }

    const segments: DiffSegment[] = [];
    let gapCount = 0;
    for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        if (op === undefined) continue;
        if (keep[i]) {
            if (gapCount > 0) {
                segments.push(gapMarker(gapCount));
                gapCount = 0;
            }
            segments.push(op);
        } else {
            gapCount += 1;
        }
    }
    if (gapCount > 0) {
        segments.push(gapMarker(gapCount));
    }

    const all = withSpans(segments);
    const shown = capSegments(all, maxLines, maxChars);
    const hidden = all.length - shown.length;
    return { segments: shown, truncated: hidden > 0, hidden, added, removed };
};
