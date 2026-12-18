import { type Rgb, surfacesFor } from "./terminalBackground.ts";

export type ColorDepth = "truecolor" | "ansi16" | "none";

export type Role =
    | "accent"
    | "accentDim"
    | "highlight"
    | "info"
    | "success"
    | "warning"
    | "caution"
    | "danger"
    | "muted"
    | "text"
    | "thinking"
    | "background"
    | "surface"
    | "surfaceRaised"
    | "selection"
    | "codeBg"
    | "diffAddBg"
    | "diffDelBg"
    | "diffAddWord"
    | "diffDelWord"
    | "modeNormal"
    | "modeAuto"
    | "modePlan"
    | "shimmerBase"
    | "shimmerPeak";

export type Palette = Readonly<Record<Role, string | undefined>>;

// Named ANSI colours are kept on truecolor terminals wherever the UI used them
// before the theme existed: they follow the user's own terminal palette, and
// this split was meant to change structure, not appearance. Hex appears only
// where a role needs a value the 16 names cannot give: the shimmer gradient,
// tinted backgrounds, orange, and a mid grey.
const TRUECOLOR: Palette = {
    accent: "cyan",
    accentDim: "#4e8f96",
    highlight: "magenta",
    info: "blue",
    success: "green",
    warning: "yellow",
    caution: "#ff8800",
    danger: "red",
    muted: "#888888",
    text: undefined,
    thinking: "magenta",
    // Set only by the black background; otherwise the terminal's own shows.
    background: undefined,
    // Derived from the terminal's own background once it answers; until then,
    // and when it never does, panels are an accent bar with no fill.
    surface: undefined,
    surfaceRaised: undefined,
    selection: undefined,
    codeBg: "#1a1a1a",
    diffAddBg: "#1f3326",
    diffDelBg: "#3a1f22",
    diffAddWord: "#2f6a3f",
    diffDelWord: "#7a2f36",
    // Hex, not names: the working scanner fades each from the composer's fill.
    modeNormal: "#4fc3d4",
    modeAuto: "#7f9cf5",
    modePlan: "#e6c15a",
    shimmerBase: "#8a5a96",
    shimmerPeak: "#ffa8ff",
};

// What chalk's own downsampling produced from the hex values above, except
// `muted`, which chalk mapped to plain white; gray is what it means.
const ANSI16: Palette = {
    accent: "cyan",
    accentDim: "cyan",
    highlight: "magenta",
    info: "blue",
    success: "green",
    warning: "yellow",
    caution: "yellowBright",
    danger: "red",
    muted: "gray",
    text: undefined,
    thinking: "magenta",
    background: undefined,
    surface: undefined,
    surfaceRaised: undefined,
    selection: undefined,
    codeBg: "black",
    diffAddBg: undefined,
    diffDelBg: undefined,
    diffAddWord: undefined,
    diffDelWord: undefined,
    modeNormal: "cyan",
    modeAuto: "blueBright",
    modePlan: "yellow",
    shimmerBase: "magenta",
    shimmerPeak: "magentaBright",
};

const NONE: Palette = Object.fromEntries(
    Object.keys(TRUECOLOR).map((role) => [role, undefined]),
) as unknown as Palette;

type Env = Readonly<Record<string, string | undefined>>;

// NO_COLOR is honoured for any non-empty value (no-color.org). Truecolor only
// when the terminal says so: a hex sent to a 256-colour tmux pane is
// approximated, and the approximation of a dim gradient step is mud.
export const detectColorDepth = (env: Env): ColorDepth => {
    if ((env["NO_COLOR"] ?? "").length > 0) return "none";
    const colorterm = (env["COLORTERM"] ?? "").toLowerCase();
    return colorterm === "truecolor" || colorterm === "24bit" ? "truecolor" : "ansi16";
};

export const paletteFor = (depth: ColorDepth): Palette => {
    switch (depth) {
        case "truecolor":
            return TRUECOLOR;
        case "ansi16":
            return ANSI16;
        case "none":
            return NONE;
    }
};

export const colorDepth: ColorDepth = detectColorDepth(process.env);

// Letter colours for the `ultrathink` keyword in the input, in order. Empty
// under NO_COLOR, where the word is drawn bold instead.
const RAINBOW: Readonly<Record<ColorDepth, readonly string[]>> = {
    truecolor: ["#ff6b6b", "#ffa94d", "#ffd43b", "#69db7c", "#4dabf7", "#9775fa", "#f783ac"],
    ansi16: ["red", "yellow", "green", "cyan", "blue", "magenta"],
    none: [],
};

export const rainbow: readonly string[] = RAINBOW[colorDepth];

const active: Record<Role, string | undefined> = { ...paletteFor(colorDepth) };
export const theme: Palette = active;

// Called once before the first frame. A tint sent to a 256-colour terminal is
// approximated, usually to the background itself, so only truecolor gets one.
export const applyTerminalBackground = (bg: Rgb): void => {
    if (colorDepth !== "truecolor") return;
    const { surface, surfaceRaised, selection } = surfacesFor(bg);
    active.surface = surface;
    active.surfaceRaised = surfaceRaised;
    active.selection = selection;
};

export const BLACK_BACKGROUND = "#000000";

// The whole UI on black, panels a few steps of gray above it. Truecolor only,
// like the tints: a 16-colour "black" is whatever the user's palette says.
export const applyBlackBackground = (): boolean => {
    if (colorDepth !== "truecolor") return false;
    active.background = BLACK_BACKGROUND;
    active.surface = "#1a1a1a";
    active.surfaceRaised = "#242424";
    active.selection = "#333333";
    return true;
};
