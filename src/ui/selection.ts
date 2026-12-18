import { cellWidth } from "./textWidth.ts";

// A selection is a stretch of screen cells, read off the frame Ink last drew,
// so what is copied is exactly what is on screen. Rows and columns are 1-based,
// as mouse reports give them; row N is line N of the frame.

export interface Point {
    readonly row: number;
    readonly col: number;
}

export interface Range {
    readonly start: Point;
    readonly end: Point;
}

const ESCAPE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
// Every CSI sequence but SGR: a frame's last line carries Ink's cursor moves.
const NON_SGR = /\x1b\[[0-?]*[ -/]*[@-ln-~]/g;

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// One row as cells: a character in the cell it starts in, "" in the cells a
// wide one covers.
export const cellsOf = (line: string): string[] => {
    const cells: string[] = [];
    for (const { segment } of segmenter.segment(line.replace(ESCAPE, ""))) {
        const width = cellWidth(segment);
        if (width === 0) {
            if (cells.length > 0) cells[cells.length - 1] += segment;
            continue;
        }
        cells.push(segment);
        for (let i = 1; i < width; i++) cells.push("");
    }
    return cells;
};

export const ordered = (a: Point, b: Point): Range =>
    a.row < b.row || (a.row === b.row && a.col <= b.col)
        ? { start: a, end: b }
        : { start: b, end: a };

// The columns of `row` the range covers, inclusive, widened so a wide
// character is taken whole; null when it covers none.
export const rowSpan = (
    cells: readonly string[],
    range: Range,
    row: number,
): readonly [number, number] | null => {
    if (row < range.start.row || row > range.end.row) return null;
    let from = row === range.start.row ? range.start.col : 1;
    let to = Math.min(row === range.end.row ? range.end.col : cells.length, cells.length);
    while (from > 1 && cells[from - 1] === "") from--;
    while (to < cells.length && cells[to] === "") to++;
    return from <= to ? [from, to] : null;
};

const spanText = (cells: readonly string[], [from, to]: readonly [number, number]): string =>
    cells.slice(from - 1, to).join("");

const PANEL_BAR = /^\s*[┃╻╹]/;
// The half rows of fill above and below a panel's text.
const PANEL_EDGE = /^\s*[▄▀]+$/;

const indentOf = (s: string): number => s.length - s.trimStart().length;

// Panels draw a bar and half rows of fill, and every line sits a few columns
// in; none of that is text. The bar becomes spaces so a panel's text and a
// reply keep the same indent, then rows after the first lose their common
// indent, so code keeps its own.
const tidy = (rows: readonly string[]): string => {
    const bare = rows.map((r) =>
        r
            .replace(PANEL_BAR, (bar) => " ".repeat(bar.length))
            .trimEnd()
            .replace(PANEL_EDGE, ""),
    );
    const rest = bare.slice(1);
    const indents = rest.filter((r) => r.length > 0).map(indentOf);
    const cut = indents.length > 0 ? Math.min(...indents) : 0;
    return [(bare[0] ?? "").trimStart(), ...rest.map((r) => r.slice(cut))]
        .join("\n")
        .replace(/^\n+|\n+$/g, "");
};

export const selectedText = (lines: readonly string[], range: Range): string => {
    const rows: string[] = [];
    for (let row = range.start.row; row <= range.end.row; row++) {
        const cells = cellsOf(lines[row - 1] ?? "");
        const span = rowSpan(cells, range, row);
        rows.push(span === null ? "" : spanText(cells, span));
    }
    return tidy(rows);
};

const WORD_STOP = /[\s"'`()[\]{}<>│┃]/u;
const TRAILING_PUNCTUATION = /[.,;:!?]/;

// The word, path or URL under a double click.
export const wordAt = (lines: readonly string[], at: Point): Range | null => {
    const cells = cellsOf(lines[at.row - 1] ?? "");
    let i = at.col - 1;
    while (i > 0 && cells[i] === "") i--;
    const cell = cells[i];
    if (cell === undefined || cell === "" || WORD_STOP.test(cell)) return null;
    let from = i;
    let to = i;
    while (from > 0 && !WORD_STOP.test(cells[from - 1]!)) from--;
    while (to < cells.length - 1 && !WORD_STOP.test(cells[to + 1]!)) to++;
    while (to > from && TRAILING_PUNCTUATION.test(cells[to]!)) to--;
    return { start: { row: at.row, col: from + 1 }, end: { row: at.row, col: to + 1 } };
};

// The row's text under a triple click, without the margin around it.
export const lineAt = (lines: readonly string[], at: Point): Range | null => {
    const cells = cellsOf(lines[at.row - 1] ?? "");
    const blank = (c: string | undefined): boolean => c === undefined || /^[\s▄▀]$/.test(c);
    let from = 0;
    while (from < cells.length && (blank(cells[from]) || /^[┃╻╹]$/.test(cells[from]!))) from++;
    let to = cells.length - 1;
    while (to >= from && blank(cells[to])) to--;
    if (from > to) return null;
    return { start: { row: at.row, col: from + 1 }, end: { row: at.row, col: to + 1 } };
};

const moveTo = (row: number, col: number): string => `\x1b[${row};${col}H`;

// The rows a range paints, and the sequence that paints them in reverse video.
// The cursor is saved and restored around it, because Ink erases its next
// frame relative to where it left the cursor.
export const paintRange = (
    lines: readonly string[],
    range: Range,
): { readonly rows: readonly number[]; readonly sequence: string } => {
    const rows: number[] = [];
    let sequence = "";
    for (let row = range.start.row; row <= range.end.row; row++) {
        const cells = cellsOf(lines[row - 1] ?? "");
        const span = rowSpan(cells, range, row);
        if (span === null) continue;
        rows.push(row);
        sequence += `${moveTo(row, span[0])}\x1b[0;7m${spanText(cells, span)}`;
    }
    return { rows, sequence };
};

// Draws `rows` again as the frame has them, taking a highlight off.
export const restoreRows = (lines: readonly string[], rows: readonly number[]): string =>
    rows
        .map(
            (row) =>
                `${moveTo(row, 1)}\x1b[0m\x1b[2K${(lines[row - 1] ?? "").replace(NON_SGR, "")}`,
        )
        .join("");

export const withSavedCursor = (sequence: string): string =>
    sequence.length === 0 ? "" : `\x1b7${sequence}\x1b[0m\x1b8`;
