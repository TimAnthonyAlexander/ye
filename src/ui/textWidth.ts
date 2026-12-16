// Widths here are terminal cells, not UTF-16 code units: a CJK character is
// one code unit and an emoji two, but both draw two cells, and a `.slice` cut
// can split a surrogate pair or a combining sequence. Text is cut only
// between grapheme clusters.

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export const cellWidth = (s: string): number => Bun.stringWidth(s);

const graphemes = (s: string): string[] => Array.from(segmenter.segment(s), (g) => g.segment);

// The longest prefix of `s` at most `width` cells wide.
export const takeCells = (s: string, width: number): string => {
    if (cellWidth(s) <= width) return s;
    let out = "";
    let used = 0;
    for (const g of graphemes(s)) {
        const w = cellWidth(g);
        if (used + w > width) break;
        out += g;
        used += w;
    }
    return out;
};

// The longest suffix of `s` at most `width` cells wide.
const takeCellsFromEnd = (s: string, width: number): string => {
    const parts = graphemes(s);
    let out = "";
    let used = 0;
    for (let i = parts.length - 1; i >= 0; i--) {
        const w = cellWidth(parts[i]!);
        if (used + w > width) break;
        out = parts[i]! + out;
        used += w;
    }
    return out;
};

export const cutEnd = (s: string, width: number): string => {
    if (cellWidth(s) <= width) return s;
    if (width <= 1) return width === 1 ? "…" : "";
    return `${takeCells(s, width - 1)}…`;
};

export const cutMiddle = (s: string, width: number): string => {
    if (cellWidth(s) <= width) return s;
    if (width <= 1) return width === 1 ? "…" : "";
    const head = takeCells(s, Math.ceil((width - 1) / 2));
    const tail = takeCellsFromEnd(s, width - 1 - cellWidth(head));
    return `${head}…${tail}`;
};

export const padCells = (s: string, width: number): string =>
    s + " ".repeat(Math.max(0, width - cellWidth(s)));
