// The home screen's wordmark as pixels, two per text row (half blocks).
// Y and E are the letters' faces, S the shaded lower half of a counter, which
// is what gives the mark its depth.
const Y = ["YY..YY", "YY..YY", "YY..YY", "YYSSYY", "YYSSYY", "YYYYYY", "....YY", "YYYYYY"];
const E = ["EEEEEE", "EE..EE", "EEEEEE", "EESSSS", "EESSSS", "EEEEEE", "......", "......"];
const LETTER_GAP = 2;

// "" is the terminal's own foreground; null draws nothing.
type Paint = string | null;

export interface WordmarkColors {
    readonly y: string | undefined;
    readonly e: string | undefined;
    // Without a shade (no truecolor, no known background) counters stay empty.
    readonly shade: string | undefined;
}

export interface Run {
    readonly text: string;
    readonly color?: string;
    readonly backgroundColor?: string;
}

const paintOf = (px: string, colors: WordmarkColors): Paint => {
    if (px === "S") return colors.shade ?? null;
    if (px === "Y") return colors.y ?? "";
    if (px === "E") return colors.e ?? "";
    return null;
};

const style = (fg: Paint, bg: Paint): Omit<Run, "text"> => ({
    ...(fg !== null && fg !== "" ? { color: fg } : {}),
    ...(bg !== null && bg !== "" ? { backgroundColor: bg } : {}),
});

// One cell from its top and bottom pixel. A colour can only sit behind a half
// block, never the terminal's default foreground, so that one is always drawn.
const cell = (top: Paint, bottom: Paint): Run => {
    if (top === null && bottom === null) return { text: " " };
    if (top === bottom) return { text: "█", ...style(top, null) };
    if (bottom === null) return { text: "▀", ...style(top, null) };
    if (top === null) return { text: "▄", ...style(bottom, null) };
    if (bottom === "") return { text: "▄", ...style(bottom, top) };
    return { text: "▀", ...style(top, bottom) };
};

const sameStyle = (a: Run, b: Run): boolean =>
    a.color === b.color && a.backgroundColor === b.backgroundColor;

export const WORDMARK_ROWS = Y.length / 2;
export const WORDMARK_WIDTH = Y[0]!.length + LETTER_GAP + E[0]!.length;

export const wordmarkRows = (colors: WordmarkColors): readonly (readonly Run[])[] => {
    const rows: Run[][] = [];
    for (let r = 0; r < Y.length; r += 2) {
        const cells: Run[] = [];
        for (const letter of [Y, E]) {
            if (cells.length > 0) cells.push({ text: " ".repeat(LETTER_GAP) });
            const top = letter[r]!;
            const bottom = letter[r + 1]!;
            for (let c = 0; c < top.length; c++) {
                cells.push(cell(paintOf(top[c]!, colors), paintOf(bottom[c]!, colors)));
            }
        }
        const runs: Run[] = [];
        for (const c of cells) {
            const last = runs[runs.length - 1];
            if (last && sameStyle(last, c))
                runs[runs.length - 1] = { ...last, text: last.text + c.text };
            else runs.push(c);
        }
        rows.push(runs);
    }
    return rows;
};
