import { cellWidth } from "../ui/textWidth.ts";
import type { ChatItem } from "./chatItems.ts";
import { messageRows } from "./markdownBlocks.ts";
import { REPLY_INDENT } from "./message.tsx";
import { lineColumns, PANEL_CHROME_COLS, PANEL_CHROME_ROWS } from "./panel.tsx";
import { toolCallRows } from "./toolCall.tsx";
import { expandedTextLines } from "./toolResult.ts";
import { blankBefore, type RenderUnit } from "./transcriptLayout.ts";

const THINKING_TAIL_ROWS = 5;

const textRows = (content: string, cols: number): number => {
    let lines = 0;
    for (const para of content.split("\n")) {
        lines += Math.max(1, Math.ceil(cellWidth(para) / Math.max(1, cols)));
    }
    return lines;
};

const itemRows = (item: ChatItem, cols: number, verbose: boolean): number => {
    switch (item.kind) {
        case "message":
            return item.role === "user"
                ? textRows(item.content, cols - PANEL_CHROME_COLS) + PANEL_CHROME_ROWS + 1
                : messageRows(item.content, lineColumns(cols) - REPLY_INDENT) +
                      (item.footer ? 3 : 1);
        case "system":
            return textRows(item.content, lineColumns(cols)) + 1;
        case "toolCall":
            return toolCallRows(item.entry, lineColumns(cols), verbose);
        case "thinking":
            if (item.status === "live") {
                if (!verbose) return 1;
                const tail = item.content.split("\n").filter((l) => l.trim().length > 0);
                return 1 + Math.min(THINKING_TAIL_ROWS, tail.length);
            }
            return 1 + (verbose ? expandedTextLines(item.content).length : 0);
        default:
            return 2;
    }
};

// Items are replaced, never mutated, when they change, so a row count cached
// on the item object is exact until the width or verbosity changes. Without it
// every frame re-measured every message of the session.
const cache = new WeakMap<ChatItem, { cols: number; verbose: boolean; rows: number }>();

const cachedItemRows = (item: ChatItem, cols: number, verbose: boolean): number => {
    const hit = cache.get(item);
    if (hit && hit.cols === cols && hit.verbose === verbose) return hit.rows;
    const rows = itemRows(item, cols, verbose);
    cache.set(item, { cols, verbose, rows });
    return rows;
};

// Rows a unit takes as the transcript draws it, including the blank line above
// it. An estimate only where text wraps at word boundaries; the pane clips, so
// an estimate that is a row off shows a row more or less, never a broken frame.
export const unitHeight = (
    unit: RenderUnit,
    prev: RenderUnit | undefined,
    cols: number,
    verbose: boolean,
): number => {
    const own =
        unit.kind === "run"
            ? 1 + (unit.entries.find((e) => e.status === "running")?.progress?.length ?? 0)
            : cachedItemRows(unit.item, cols, verbose);
    return own + (blankBefore(prev, unit, verbose) ? 1 : 0);
};

export interface Scroll {
    // Rows scrolled up from the bottom, as of when the transcript was `total`
    // rows tall. Output arriving while scrolled up grows the total, and the
    // offset grows with it, so the rows being read stay where they are.
    readonly offset: number;
    readonly total: number;
}

export const AT_BOTTOM: Scroll = { offset: 0, total: 0 };

// The furthest up the pane can scroll. While scrolled up, the "rows below" line
// takes one of the pane's rows, so the transcript's first row is in view only
// one row further up than the pane is tall.
export const maxOffset = (total: number, paneRows: number): number =>
    Math.max(0, total - Math.max(1, paneRows - 1));

export const resolveOffset = (scroll: Scroll, total: number, paneRows: number): number =>
    scroll.offset === 0
        ? 0
        : Math.min(maxOffset(total, paneRows), Math.max(0, scroll.offset + total - scroll.total));

export interface TranscriptWindow {
    // Units [start, end) are drawn.
    readonly start: number;
    readonly end: number;
    // Rows of the last drawn unit that sit below the pane, pushed out of view.
    readonly shift: number;
}

// Which units to draw for a pane of `paneRows`, scrolled `offset` rows up from
// the bottom (`heights` includes anything drawn after the units, as its last
// entry). Units wholly below the view are skipped, then units are taken upward
// until the pane is full; one more than fits is fine, the pane clips its top.
export const transcriptWindow = (
    heights: readonly number[],
    offset: number,
    paneRows: number,
): TranscriptWindow => {
    let end = heights.length;
    let below = 0;
    while (end > 0 && below + heights[end - 1]! <= offset) {
        below += heights[end - 1]!;
        end -= 1;
    }
    const shift = end > 0 ? offset - below : 0;
    let start = end;
    let used = 0;
    while (start > 0 && used < paneRows + shift) {
        used += heights[start - 1]!;
        start -= 1;
    }
    return { start, end, shift };
};
