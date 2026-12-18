import type { ColorDepth } from "../ui/theme.ts";
import { mixHex } from "./shimmer.ts";
import type { Segment } from "./statusLayout.ts";

export const SCANNER_CELLS = 8;
export const SCANNER_STEP_MS = 80;

// Both East-Asian Neutral and not emoji, so one column everywhere (see
// spinner.ts for the traps): the full block and `·` are Ambiguous.
export const SCANNER_LIT = "▮";
export const SCANNER_OFF = "⬝";

// The head and the cells it just left, brightest first. The tail stays
// brighter than the resting dots, or it reads as a gap.
const TRAIL: readonly number[] = [1, 0.65, 0.45, 0.3];
const OFF_LEVEL = 0.22;

// The head's cell at a step, bouncing between both ends.
export const scannerPos = (step: number, cells: number): number => {
    const span = cells - 1;
    if (span <= 0) return 0;
    const t = step % (2 * span);
    return t <= span ? t : 2 * span - t;
};

// Each cell's brightness: the head's recent positions, so the trail folds back
// on itself at the ends instead of jumping.
export const scannerLevels = (elapsedMs: number, cells: number): readonly number[] => {
    const step = Math.floor(Math.max(0, elapsedMs) / SCANNER_STEP_MS);
    const levels: number[] = Array.from({ length: cells }, () => 0);
    TRAIL.forEach((level, back) => {
        if (step - back < 0) return;
        const at = scannerPos(step - back, cells);
        levels[at] = Math.max(levels[at] ?? 0, level);
    });
    return levels;
};

const isHex = (c: string | undefined): c is string => c !== undefined && c.startsWith("#");

// On truecolor with a known fill the trail fades into it; otherwise bold, plain
// and dim carry the same steps, and still read under NO_COLOR.
export const scannerLine = (
    elapsedMs: number,
    cells: number,
    depth: ColorDepth,
    color: string | undefined,
    fill: string | undefined,
): Segment[] =>
    scannerLevels(elapsedMs, cells).map((level) => {
        if (depth === "truecolor" && isHex(color) && isHex(fill)) {
            return level > 0
                ? { text: SCANNER_LIT, color: mixHex(fill, color, level) }
                : { text: SCANNER_OFF, color: mixHex(fill, color, OFF_LEVEL) };
        }
        const tint = color === undefined ? {} : { color };
        if (level === 1) return { text: SCANNER_LIT, ...tint, bold: true };
        if (level > 0) return { text: SCANNER_LIT, ...tint, dim: level < 0.5 };
        return { text: SCANNER_OFF, ...tint, dim: true };
    });
