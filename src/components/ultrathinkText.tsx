import { Text } from "ink";
import { ultrathinkSpans } from "../pipeline/ultrathink.ts";
import { rainbow } from "../ui/theme.ts";

export interface RowSegment {
    readonly text: string;
    readonly cursor: boolean;
    // Position within an `ultrathink` keyword, which picks its rainbow colour.
    readonly letter: number | null;
}

// Text cut into runs that draw alike: the cursor cell, each keyword letter, and
// the plain text between. A cursor past the end is a blank cell of its own.
export const rowSegments = (
    text: string,
    startInValue: number,
    cursorOffset: number | null,
    spans: readonly (readonly [number, number])[],
): readonly RowSegment[] => {
    const out: RowSegment[] = [];
    const cells = cursorOffset !== null && cursorOffset >= text.length ? `${text} ` : text;
    for (let i = 0; i < cells.length; i++) {
        const at = startInValue + i;
        const span = spans.find(([s, e]) => at >= s && at < e);
        const letter = span !== undefined && i < text.length ? at - span[0] : null;
        const cursor = i === cursorOffset;
        const last = out[out.length - 1];
        if (last && letter === null && last.letter === null && !cursor && !last.cursor) {
            out[out.length - 1] = { ...last, text: last.text + cells[i] };
        } else {
            out.push({ text: cells[i]!, cursor, letter });
        }
    }
    return out;
};

// Under NO_COLOR there is no rainbow, so the keyword is bold instead.
export const letterStyle = (
    letter: number | null,
): { readonly bold?: boolean; readonly color?: string } => {
    if (letter === null) return {};
    if (rainbow.length === 0) return { bold: true };
    return { color: rainbow[letter % rainbow.length]! };
};

// A message as typed, with each `ultrathink` that counted drawn in rainbow
// letters, as the input drew it. Goes inside a <Text>.
export const UltrathinkText = ({ text }: { readonly text: string }) => {
    const spans = ultrathinkSpans(text);
    if (spans.length === 0) return <>{text}</>;
    return (
        <>
            {rowSegments(text, 0, null, spans).map((seg, i) => (
                <Text key={i} {...letterStyle(seg.letter)}>
                    {seg.text}
                </Text>
            ))}
        </>
    );
};
