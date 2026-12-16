import { cellWidth, takeCells } from "../ui/textWidth.ts";
import type { ColorDepth, Palette } from "../ui/theme.ts";
import type { DiffSegment, EditDiff } from "./editDiff.ts";

export interface DiffRun {
    readonly text: string;
    readonly color?: string;
    readonly backgroundColor?: string;
    readonly bold?: boolean;
    readonly dim?: boolean;
}

export type DiffRow = readonly DiffRun[];

const MARKER_WIDTH = 2;
const TAB = "    ";

// A tab's width depends on the column it lands in, which would break the
// padding that makes a tinted line read as a block.
const expandTabs = (s: string): string => s.replace(/\t/g, TAB);

interface Piece {
    readonly text: string;
    readonly changed: boolean;
}

// Cuts the pieces to `width` cells (ending in `…` when cut) and pads the last
// one so the background runs to the edge.
const fitPieces = (pieces: readonly Piece[], width: number): readonly Piece[] => {
    const total = pieces.reduce((n, p) => n + cellWidth(p.text), 0);
    if (total <= width) {
        if (total === width) return pieces;
        const pad = " ".repeat(width - total);
        return [...pieces, { text: pad, changed: false }];
    }
    const out: Piece[] = [];
    let left = Math.max(0, width - 1);
    for (const p of pieces) {
        if (left <= 0) break;
        const text = takeCells(p.text, left);
        out.push({ text, changed: p.changed });
        left -= cellWidth(text);
        if (text.length < p.text.length) break;
    }
    out.push({ text: "…", changed: false });
    return out;
};

const piecesOf = (seg: DiffSegment): readonly Piece[] =>
    seg.spans !== undefined
        ? seg.spans.map((s) => ({ text: expandTabs(s.text), changed: s.changed }))
        : [{ text: expandTabs(seg.line), changed: false }];

const changeRow = (seg: DiffSegment, width: number, depth: ColorDepth, theme: Palette): DiffRow => {
    const isAdd = seg.type === "add";
    const fg = isAdd ? theme.success : theme.danger;
    const marker: DiffRun = { text: isAdd ? "+ " : "- ", ...(fg ? { color: fg } : {}) };
    const pieces = fitPieces(piecesOf(seg), Math.max(1, width - MARKER_WIDTH));
    if (depth === "truecolor") {
        // Background tints carry add/del here, so the code keeps its normal
        // foreground and stays readable.
        const lineBg = isAdd ? theme.diffAddBg : theme.diffDelBg;
        const wordBg = isAdd ? theme.diffAddWord : theme.diffDelWord;
        return [
            marker,
            ...pieces.map((p) => {
                const bg = p.changed ? wordBg : lineBg;
                return { text: p.text, ...(bg ? { backgroundColor: bg } : {}) };
            }),
        ];
    }
    // 16 colours have no tint subtle enough to sit under text, and any fixed
    // background is a solid bar on a terminal whose own background differs
    // from it, so the line keeps its red/green foreground, the changed words
    // go bold, and nothing is painted behind it.
    return [
        marker,
        ...pieces.map((p) => ({
            text: p.text,
            ...(fg ? { color: fg } : {}),
            ...(p.changed ? { bold: true } : {}),
        })),
    ];
};

// Unchanged lines carry no background: a tint of their own read as a third
// kind of change next to the add/del tints.
const contextRow = (seg: DiffSegment, width: number): DiffRow => {
    if (seg.type === "gap") {
        const text = fitPieces([{ text: seg.line, changed: false }], width)
            .map((p) => p.text)
            .join("");
        return [{ text: text.trimEnd(), dim: true }];
    }
    const pieces = fitPieces(piecesOf(seg), Math.max(1, width - MARKER_WIDTH));
    return [
        { text: "  ", dim: true },
        {
            text: pieces
                .map((p) => p.text)
                .join("")
                .trimEnd(),
            dim: true,
        },
    ];
};

const TINT_PADDING = 2;

// The tint runs to the longest line of the chunk, not to the terminal edge: on
// a wide terminal a full-width band ran far past the code it marks.
const blockWidth = (diff: EditDiff, width: number): number => {
    const longest = diff.segments.reduce(
        (n, seg) => Math.max(n, cellWidth(expandTabs(seg.line))),
        0,
    );
    return Math.min(width, MARKER_WIDTH + longest + TINT_PADDING);
};

export const diffRows = (
    diff: EditDiff,
    width: number,
    depth: ColorDepth,
    theme: Palette,
): readonly DiffRow[] => {
    const block = blockWidth(diff, width);
    return diff.segments.map((seg) =>
        seg.type === "add" || seg.type === "del"
            ? changeRow(seg, block, depth, theme)
            : contextRow(seg, width),
    );
};

// Verbose is already the expanded view, so it has no key left to offer.
export const hiddenRowsLabel = (hidden: number, verbose: boolean): string =>
    `… ${hidden} more line${hidden === 1 ? "" : "s"}${verbose ? "" : " · ctrl+o"}`;
