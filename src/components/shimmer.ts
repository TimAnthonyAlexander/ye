import type { ColorDepth, Palette } from "../ui/theme.ts";
import { SHIMMER_LEVELS, SHIMMER_RADIUS, WAVE_STEP_MS } from "./spinner.ts";

export interface ShimmerRun {
    readonly text: string;
    readonly color: string | undefined;
    readonly bold: boolean;
    readonly dim: boolean;
}

// Head position in cells for a ping-pong sweep over `length` cells, moving one
// cell per WAVE_STEP_MS. Fractional, so the truecolor band glides between
// cells at the clock rate instead of hopping once per step.
export const shimmerHead = (elapsedMs: number, length: number): number => {
    if (length <= 1) return 0;
    const span = length - 1;
    const t = (Math.max(0, elapsedMs) / WAVE_STEP_MS) % (2 * span);
    return t <= span ? t : 2 * span - t;
};

const parseHex = (hex: string): readonly [number, number, number] | null => {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (!m) return null;
    return [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)];
};

const toHex = (n: number): string => Math.round(n).toString(16).padStart(2, "0");

export const mixHex = (from: string, to: string, t: number): string => {
    const a = parseHex(from);
    const b = parseHex(to);
    if (!a || !b) return t < 0.5 ? from : to;
    const k = Math.min(1, Math.max(0, t));
    return `#${toHex(a[0] + (b[0] - a[0]) * k)}${toHex(a[1] + (b[1] - a[1]) * k)}${toHex(a[2] + (b[2] - a[2]) * k)}`;
};

// 1 at the head, 0 from SHIMMER_RADIUS cells away, a raised cosine between:
// no hard edge where the band meets the base colour.
export const shimmerIntensity = (distance: number): number => {
    const d = Math.abs(distance);
    if (d >= SHIMMER_RADIUS) return 0;
    return 0.5 * (1 + Math.cos((Math.PI * d) / SHIMMER_RADIUS));
};

const sameStyle = (a: Omit<ShimmerRun, "text">, b: Omit<ShimmerRun, "text">): boolean =>
    a.color === b.color && a.bold === b.bold && a.dim === b.dim;

const toRuns = (
    chars: readonly string[],
    styleAt: (i: number) => Omit<ShimmerRun, "text">,
): readonly ShimmerRun[] => {
    const runs: ShimmerRun[] = [];
    chars.forEach((ch, i) => {
        const style = styleAt(i);
        const last = runs[runs.length - 1];
        if (last && sameStyle(last, style))
            runs[runs.length - 1] = { ...last, text: last.text + ch };
        else runs.push({ text: ch, ...style });
    });
    return runs;
};

// Without truecolor the gradient has no colours to interpolate through, so it
// keeps the original three steps: bright bold head, plain neighbours, dim rest.
// With NO_COLOR the palette is empty and those steps still read through bold
// and dim alone.
const steppedStyle =
    (head: number, palette: Palette) =>
    (i: number): Omit<ShimmerRun, "text"> => {
        const d = Math.abs(i - head);
        if (d === 0) return { color: palette.shimmerPeak, bold: true, dim: false };
        if (d === 1) return { color: palette.shimmerBase, bold: false, dim: false };
        return { color: palette.shimmerBase, bold: false, dim: true };
    };

const gradientStyle =
    (head: number, base: string, peak: string) =>
    (i: number): Omit<ShimmerRun, "text"> => {
        const level = Math.round(shimmerIntensity(i - head) * SHIMMER_LEVELS) / SHIMMER_LEVELS;
        return { color: mixHex(base, peak, level), bold: false, dim: false };
    };

export const shimmerRuns = (
    text: string,
    elapsedMs: number,
    depth: ColorDepth,
    palette: Palette,
): readonly ShimmerRun[] => {
    const chars = [...text];
    const base = palette.shimmerBase;
    const peak = palette.shimmerPeak;
    if (depth === "truecolor" && base !== undefined && peak !== undefined) {
        return toRuns(chars, gradientStyle(shimmerHead(elapsedMs, chars.length), base, peak));
    }
    const step = Math.floor(Math.max(0, elapsedMs) / WAVE_STEP_MS) * WAVE_STEP_MS;
    return toRuns(chars, steppedStyle(shimmerHead(step, chars.length), palette));
};
