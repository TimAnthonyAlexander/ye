const FENCE = /^ {0,3}(```|~~~)/;
const LEADING_BLANK_LINES = /^(?:[ \t]*\n)+/;

export interface FinishedSplit {
    // Paragraphs that can no longer change, ready for scrollback. Empty when
    // nothing is finished yet.
    readonly done: string;
    // What is still being written. Leading blank lines are dropped: the piece
    // committed before it already draws one below itself.
    readonly rest: string;
}

// Splits streamed assistant text at its last blank line outside a fenced code
// block. Everything above that line is finished: a delta can only extend the
// last paragraph. The renderer has no block syntax beyond fences, so drawing
// the two halves separately looks the same as drawing them together.
export const splitFinished = (text: string): FinishedSplit => {
    const lines = text.split("\n");
    let inFence = false;
    let hasContent = false;
    let doneEnd = -1;
    let restStart = -1;
    let pos = 0;
    // The last element is the line still being written, so it is never a
    // boundary: only a line followed by "\n" is complete.
    for (let i = 0; i < lines.length - 1; i++) {
        const line = lines[i]!;
        if (FENCE.test(line)) {
            inFence = !inFence;
        } else if (!inFence && line.trim().length === 0) {
            if (hasContent) {
                doneEnd = pos;
                restStart = pos + line.length + 1;
            }
        } else {
            hasContent = true;
        }
        pos += line.length + 1;
    }
    if (doneEnd < 0) return { done: "", rest: text };
    return {
        done: text.slice(0, doneEnd).replace(/\s+$/, ""),
        rest: text.slice(restStart).replace(LEADING_BLANK_LINES, ""),
    };
};

export const dropLeadingBlankLines = (text: string): string =>
    text.replace(LEADING_BLANK_LINES, "");
