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
    | "userBg"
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
    userBg: "#3a3a3a",
    codeBg: "#1a1a1a",
    diffAddBg: "#1f3326",
    diffDelBg: "#3a1f22",
    diffAddWord: "#2f6a3f",
    diffDelWord: "#7a2f36",
    modeNormal: "cyan",
    modeAuto: "yellow",
    modePlan: "magenta",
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
    userBg: "black",
    codeBg: "black",
    diffAddBg: undefined,
    diffDelBg: undefined,
    diffAddWord: undefined,
    diffDelWord: undefined,
    modeNormal: "cyan",
    modeAuto: "yellow",
    modePlan: "magenta",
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
export const theme: Palette = paletteFor(colorDepth);
