// Shared by Thinking (between-turn), ThinkingLive and the running-tool glyph.
// One source of truth so the cadence and glyphs match — visual unity matters
// more than per-component flexibility.

// Grows evenly, then shrinks back the same way (ping-pong), so no frame snaps
// from the largest star to the smallest. Two width traps rule glyphs out:
// `·` and `✽`, the natural ends of this family, are East-Asian Ambiguous and
// draw two columns under CJK locales; `✳`, `✴` and `❇` are emoji
// (Extended_Pictographic), which Ink's string-width measures as two columns
// while most terminals draw one, so the row after them shifts.
// spinner.test.ts enforces both for whatever this list becomes.
const GROW = ["✢", "✣", "✤", "✱", "✶", "✻"] as const;
export const FRAMES: readonly string[] = [...GROW, ...GROW.slice(1, -1).reverse()];
export const FRAME_MS = 120;

// The shimmer head moves one character per WAVE_STEP_MS and bounces at both
// ends of the verb.
export const WAVE_STEP_MS = 110;
// Truecolor band: the colour falls from shimmerPeak to shimmerBase over this
// many cells either side of the head, on a cosine curve.
export const SHIMMER_RADIUS = 3;
// Gradient levels between base and peak. Quantising lets neighbouring cells
// that land on the same level merge into one <Text>.
export const SHIMMER_LEVELS = 8;
