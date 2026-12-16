export interface LineOp {
    readonly type: "eq" | "del" | "add";
    readonly line: string;
}

// The LCS table is (m+1)·(n+1) 32-bit cells. Past this a whole-file Write over a
// large file would allocate hundreds of MB for a cosmetic count, so the middle
// is reported as replaced outright: still a correct diff, just not a minimal one.
const MAX_CELLS = 4_000_000;

const lcsOps = (oldLines: readonly string[], newLines: readonly string[]): LineOp[] => {
    const m = oldLines.length;
    const n = newLines.length;
    if ((m + 1) * (n + 1) > MAX_CELLS) {
        return [
            ...oldLines.map((line) => ({ type: "del" as const, line })),
            ...newLines.map((line) => ({ type: "add" as const, line })),
        ];
    }
    const w = n + 1;
    const dp = new Uint32Array((m + 1) * w);
    for (let i = 1; i <= m; i++) {
        const oi = oldLines[i - 1];
        const row = i * w;
        const rowPrev = (i - 1) * w;
        for (let j = 1; j <= n; j++) {
            if (oi === newLines[j - 1]) {
                dp[row + j] = (dp[rowPrev + (j - 1)] ?? 0) + 1;
            } else {
                const up = dp[rowPrev + j] ?? 0;
                const left = dp[row + (j - 1)] ?? 0;
                dp[row + j] = up > left ? up : left;
            }
        }
    }
    const ops: LineOp[] = [];
    let i = m;
    let j = n;
    while (i > 0 || j > 0) {
        const oi = i > 0 ? oldLines[i - 1] : undefined;
        const nj = j > 0 ? newLines[j - 1] : undefined;
        if (i > 0 && j > 0 && oi !== undefined && oi === nj) {
            ops.push({ type: "eq", line: oi });
            i -= 1;
            j -= 1;
            continue;
        }
        const up = i > 0 ? (dp[(i - 1) * w + j] ?? 0) : 0;
        const left = j > 0 ? (dp[i * w + (j - 1)] ?? 0) : 0;
        if (j > 0 && (i === 0 || left >= up)) {
            ops.push({ type: "add", line: nj ?? "" });
            j -= 1;
        } else {
            ops.push({ type: "del", line: oi ?? "" });
            i -= 1;
        }
    }
    return ops.reverse();
};

// Line-level diff. The common prefix and suffix are peeled off first, which is
// what keeps a Write that changes a few lines of a long file cheap.
export const lineOps = (oldLines: readonly string[], newLines: readonly string[]): LineOp[] => {
    let start = 0;
    while (
        start < oldLines.length &&
        start < newLines.length &&
        oldLines[start] === newLines[start]
    ) {
        start++;
    }
    let endOld = oldLines.length;
    let endNew = newLines.length;
    while (endOld > start && endNew > start && oldLines[endOld - 1] === newLines[endNew - 1]) {
        endOld--;
        endNew--;
    }
    const eq = (line: string): LineOp => ({ type: "eq", line });
    return [
        ...oldLines.slice(0, start).map(eq),
        ...lcsOps(oldLines.slice(start, endOld), newLines.slice(start, endNew)),
        ...oldLines.slice(endOld).map(eq),
    ];
};

export interface LineChangeCount {
    readonly added: number;
    readonly removed: number;
}

export const countOps = (ops: readonly LineOp[]): LineChangeCount => {
    let added = 0;
    let removed = 0;
    for (const op of ops) {
        if (op.type === "add") added++;
        else if (op.type === "del") removed++;
    }
    return { added, removed };
};

export const countLineChanges = (oldText: string, newText: string): LineChangeCount =>
    countOps(lineOps(oldText.split("\n"), newText.split("\n")));
