// Shared by Thinking (between-turn), ThinkingLive and the running-tool glyph.
// One source of truth so the cadence and glyphs match — visual unity matters
// more than per-component flexibility.

// A gap of two dots circling a 2x3 braille cell. Two width traps rule glyphs
// out: East-Asian Ambiguous ones draw two columns under CJK locales, and emoji
// (Extended_Pictographic) are measured as two columns by Ink's string-width
// while most terminals draw one. spinner.test.ts enforces both.
export const FRAMES: readonly string[] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const FRAME_MS = 80;

// The shimmer head moves one character per WAVE_STEP_MS and bounces at both
// ends of the verb.
export const WAVE_STEP_MS = 110;
// Truecolor band: the colour falls from shimmerPeak to shimmerBase over this
// many cells either side of the head, on a cosine curve.
export const SHIMMER_RADIUS = 3;
// Gradient levels between base and peak. Quantising lets neighbouring cells
// that land on the same level merge into one <Text>.
export const SHIMMER_LEVELS = 8;
