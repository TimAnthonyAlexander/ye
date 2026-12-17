import { cellWidth, takeCells } from "../ui/textWidth.ts";

export interface Run {
    readonly text: string;
    readonly bold: boolean;
    readonly code: boolean;
    // A list item's `-`, `*`, `+` or `1.`, drawn in a colour of its own.
    readonly marker?: boolean;
}

const LIST_MARKER = /([ \t]*)([-*+]|\d{1,3}[.)])(?=[ \t])/y;

// Splits text into bold (`**...**`), inline-code (`` `...` ``) and list-marker
// runs. During streaming an unclosed `**` keeps `bold` on through end-of-buffer;
// the next chunk re-parses cleanly when the closing marker arrives.
export const parseInline = (s: string): readonly Run[] => {
    const out: Run[] = [];
    let buf = "";
    let bold = false;
    let i = 0;
    const flush = () => {
        if (buf.length > 0) {
            out.push({ text: buf, bold, code: false });
            buf = "";
        }
    };
    while (i < s.length) {
        if (i === 0 || s[i - 1] === "\n") {
            LIST_MARKER.lastIndex = i;
            const m = LIST_MARKER.exec(s);
            if (m !== null) {
                buf += m[1]!;
                flush();
                out.push({ text: m[2]!, bold: false, code: false, marker: true });
                i = LIST_MARKER.lastIndex;
                continue;
            }
        }
        if (s[i] === "`") {
            const end = s.indexOf("`", i + 1);
            if (end > i) {
                flush();
                out.push({ text: s.slice(i + 1, end), bold, code: true });
                i = end + 1;
                continue;
            }
        }
        if (s[i] === "*" && s[i + 1] === "*") {
            flush();
            bold = !bold;
            i += 2;
            continue;
        }
        buf += s[i];
        i++;
    }
    flush();
    return out;
};

export type Align = "left" | "center" | "right";

export interface Table {
    readonly header: readonly string[];
    readonly aligns: readonly Align[];
    readonly rows: readonly (readonly string[])[];
    // The table as the model wrote it, drawn when the terminal is too narrow.
    readonly source: string;
}

export type Block =
    | { readonly kind: "text"; readonly text: string }
    | { readonly kind: "table"; readonly table: Table };

const isRow = (line: string): boolean => line.trimStart().startsWith("|");

// `| a | b\|c |` → ["a", "b|c"]. A pipe inside a code span stays in the cell.
const splitCells = (line: string): string[] => {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
    const cells: string[] = [];
    let cur = "";
    let inCode = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i]!;
        if (c === "\\" && s[i + 1] === "|") {
            cur += "|";
            i++;
        } else if (c === "`") {
            inCode = !inCode;
            cur += c;
        } else if (c === "|" && !inCode) {
            cells.push(cur.trim());
            cur = "";
        } else cur += c;
    }
    cells.push(cur.trim());
    return cells;
};

const parseSeparator = (line: string): Align[] | null => {
    if (!isRow(line)) return null;
    const cells = splitCells(line);
    const aligns: Align[] = [];
    for (const cell of cells) {
        if (!/^:?-+:?$/.test(cell)) return null;
        const left = cell.startsWith(":");
        const right = cell.endsWith(":");
        aligns.push(left && right ? "center" : right ? "right" : "left");
    }
    return aligns;
};

const fitCells = (cells: readonly string[], n: number): string[] =>
    Array.from({ length: n }, (_, i) => cells[i] ?? "");

export const splitBlocks = (content: string): readonly Block[] => {
    const lines = content.split("\n");
    const blocks: Block[] = [];
    let text: string[] = [];
    const flushText = () => {
        const joined = text.join("\n").replace(/^\n+|\n+$/g, "");
        if (joined.length > 0) blocks.push({ kind: "text", text: joined });
        text = [];
    };
    let i = 0;
    while (i < lines.length) {
        const line = lines[i]!;
        const aligns = isRow(line) && i + 1 < lines.length ? parseSeparator(lines[i + 1]!) : null;
        if (aligns === null) {
            text.push(line);
            i++;
            continue;
        }
        flushText();
        const header = splitCells(line);
        const n = header.length;
        let j = i + 2;
        const rows: string[][] = [];
        while (j < lines.length && isRow(lines[j]!)) {
            rows.push(fitCells(splitCells(lines[j]!), n));
            j++;
        }
        blocks.push({
            kind: "table",
            table: {
                header,
                aligns: Array.from({ length: n }, (_, c) => aligns[c] ?? "left"),
                rows,
                source: lines.slice(i, j).join("\n"),
            },
        });
        i = j;
    }
    flushText();
    return blocks;
};

// One piece of a drawn table line: padding or a run of cell text.
export type Piece = Run;

export interface TableLine {
    readonly header: boolean;
    // Every other body row, so a row whose cells wrap still reads as one row.
    readonly stripe: boolean;
    readonly pieces: readonly Piece[];
}

const runsWidth = (runs: readonly Run[]): number => runs.reduce((w, r) => w + cellWidth(r.text), 0);

// Word-wraps styled runs to `width` cells. A word wider than a line is cut.
export const wrapRuns = (runs: readonly Run[], width: number): Run[][] => {
    const lines: Run[][] = [[]];
    let used = 0;
    const push = (text: string, run: Run) => {
        lines[lines.length - 1]!.push({ ...run, text });
        used += cellWidth(text);
    };
    const trimLine = () => {
        const line = lines[lines.length - 1]!;
        const last = line[line.length - 1];
        if (last !== undefined && /\s$/.test(last.text)) {
            line[line.length - 1] = { ...last, text: last.text.trimEnd() };
        }
    };
    const newLine = () => {
        trimLine();
        lines.push([]);
        used = 0;
    };
    for (const run of runs) {
        for (const token of run.text.match(/\s+|\S+/g) ?? []) {
            if (/^\s/.test(token)) {
                if (used === 0) continue;
                if (used + 1 > width) newLine();
                else push(" ", run);
                continue;
            }
            let word = token;
            while (used + cellWidth(word) > width) {
                if (used > 0 && cellWidth(word) <= width) {
                    newLine();
                    break;
                }
                let head = takeCells(word, width - used);
                // A character wider than the whole line still has to go somewhere.
                if (head.length === 0 && used === 0) head = Array.from(word)[0]!;
                push(head, run);
                word = word.slice(head.length);
                newLine();
            }
            if (word.length > 0) push(word, run);
        }
    }
    trimLine();
    if (lines.length > 1 && lines[lines.length - 1]!.length === 0) lines.pop();
    return lines;
};

const MIN_COLUMN = 3;

// Column widths that fit `width` cells, taken from the widest column first.
// Null when even the narrowest columns do not fit.
const columnWidths = (cells: readonly (readonly Run[])[][], width: number): number[] | null => {
    const n = cells[0]!.length;
    const widths = Array.from({ length: n }, (_, c) =>
        Math.max(1, ...cells.map((row) => runsWidth(row[c]!))),
    );
    const budget = width - (GAP.length * (n - 1) + 2);
    let total = widths.reduce((a, b) => a + b, 0);
    while (total > budget) {
        let widest = 0;
        for (let c = 1; c < n; c++) if (widths[c]! > widths[widest]!) widest = c;
        if (widths[widest]! <= MIN_COLUMN) return null;
        widths[widest]!--;
        total--;
    }
    return widths;
};

const GAP = "   ";

const space = (count: number): Piece => ({ text: " ".repeat(count), bold: false, code: false });

const pad = (line: readonly Run[], width: number, align: Align): Piece[] => {
    const room = width - runsWidth(line);
    const before = align === "left" ? 0 : align === "right" ? room : Math.floor(room / 2);
    return [space(before), ...line, space(room - before)];
};

// The table drawn as lines of pieces, at most `width` cells wide, or null when
// it cannot fit. Columns are set apart by space, not rules; each line has one
// cell of padding at either end so a tinted row has an edge.
export const layoutTable = (table: Table, width: number): TableLine[] | null => {
    const parsed = [table.header, ...table.rows].map((row) => row.map((c) => parseInline(c)));
    const widths = columnWidths(parsed, width);
    if (widths === null) return null;
    const out: TableLine[] = [];
    parsed.forEach((row, r) => {
        const wrapped = row.map((cell, c) => wrapRuns(cell, widths[c]!));
        const height = Math.max(1, ...wrapped.map((w) => w.length));
        for (let k = 0; k < height; k++) {
            const pieces: Piece[] = [space(1)];
            wrapped.forEach((cell, c) => {
                if (c > 0) pieces.push(space(GAP.length));
                pieces.push(...pad(cell[k] ?? [], widths[c]!, table.aligns[c]!));
            });
            pieces.push(space(1));
            out.push({ header: r === 0, stripe: r > 0 && r % 2 === 0, pieces });
        }
    });
    return out;
};

// Rows a message takes on screen at `cols` columns. An estimate for text,
// which wraps at word boundaries; exact for a table.
export const messageRows = (content: string, cols: number): number => {
    let rows = 0;
    for (const block of splitBlocks(content)) {
        const text = block.kind === "text" ? block.text : block.table.source;
        const table = block.kind === "table" ? layoutTable(block.table, cols) : null;
        if (table !== null) {
            rows += table.length;
            continue;
        }
        for (const para of text.split("\n")) {
            rows += Math.max(1, Math.ceil(cellWidth(para) / Math.max(1, cols)));
        }
    }
    return Math.max(1, rows);
};
