// Hardcoded per-model context-size table. Anthropic does not expose a discovery
// endpoint Ye reads, so this is the source of truth. Pipeline calls
// getContextSize(model) once per session; if the model is not listed, the
// provider falls back to FALLBACK_CONTEXT_WINDOW.
//
// Every current model exposes a 1M-token context window on the raw Anthropic
// API with no beta header. Haiku 4.5 caps at 200K and has no 1M variant.
export const ANTHROPIC_CONTEXT_SIZES: Readonly<Record<string, number>> = {
    "claude-fable-5-2": 1_000_000,
    "claude-fable-5-1": 1_000_000,
    "claude-fable-5": 1_000_000,
    "claude-opus-5-6": 1_000_000,
    "claude-opus-5-5": 1_000_000,
    "claude-opus-5": 1_000_000,
    "claude-opus-4-8": 1_000_000,
    "claude-opus-4-7": 1_000_000,
    "claude-opus-4-6": 1_000_000,
    "claude-sonnet-5-6": 1_000_000,
    "claude-sonnet-5-5": 1_000_000,
    "claude-sonnet-5": 1_000_000,
    "claude-sonnet-4-6": 1_000_000,
    "claude-haiku-5-5": 1_000_000,
    "claude-haiku-4-5": 200_000,
};

interface ClaudeVersion {
    readonly family: string;
    readonly major: number;
    readonly minor: number;
}

// `claude-opus-5-5`, `claude-opus-5`, `claude-haiku-4-5-20251001`, and dario's
// `claude-opus-5-5[1m]` all parse. A dated id's snapshot suffix is not a minor
// version, which is why a segment longer than two digits is ignored.
export const parseClaudeVersion = (model: string): ClaudeVersion | null => {
    const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(model);
    if (!m || m[1] === undefined) return null;
    return {
        family: m[1],
        major: Number(m[2]),
        minor: m[3] === undefined ? 0 : Number(m[3]),
    };
};

const atLeast = (v: ClaudeVersion, major: number, minor: number): boolean =>
    v.major > major || (v.major === major && v.minor >= minor);

// Sampling params (temperature/top_p/top_k) were removed from Opus 4.7 onward
// and from every model since — the whole 5 family and Fable. Sending one is a
// 400, not a silent ignore. Expressed as a version rule so a new 5.x model is
// covered without an edit; the 4.6 line and Haiku 4.5 still accept them.
export const rejectsSampling = (model: string): boolean => {
    const v = parseClaudeVersion(model);
    if (!v) return false;
    if (v.family === "fable" || v.major >= 5) return true;
    return v.family === "opus" && atLeast(v, 4, 7);
};

// The dynamic-filtering web search tool requires Claude 4.6 or later; anything
// older (Haiku 4.5 included) only knows the basic variant.
export const webSearchToolType = (model: string): string => {
    const v = parseClaudeVersion(model);
    const dynamic = v !== null && (v.family === "fable" || atLeast(v, 4, 6));
    return dynamic ? "web_search_20260318" : "web_search_20250305";
};

export type ClaudeEffort = "low" | "medium" | "high" | "xhigh" | "max";

// How a model turns thinking off, for calls that do not want it. Each model
// 400s on some of these, so the cheapest valid one is per model:
//   disabled      — `{type:"disabled"}`; Opus 5 and Haiku 5.5 accept it only
//                   at effort high or below, which the off path (effort low)
//                   always satisfies.
//   between_tools — Sonnet 5.5's replacement for disabled, which it rejects.
//   omit          — thinking cannot be turned off (Opus 5.5+, Sonnet 5.6, Fable); leave the
//                   field out and let effort low keep it short.
export type ThinkingOff = "disabled" | "between_tools" | "omit";

export interface ClaudeThinkingSpec {
    // "none" sends no thinking config and no effort: the model either has no
    // adaptive mode or Ye chooses not to think there.
    readonly thinking: "adaptive" | "none";
    // Opus 4.7+ and the 5 family stream empty thinking text unless asked for a
    // summary, which would leave the live reasoning tail blank.
    readonly summarized: boolean;
    // Effort levels the model accepts. Empty = the parameter is a 400.
    readonly efforts: readonly ClaudeEffort[];
    readonly off: ThinkingOff;
}

const ALL_EFFORTS: readonly ClaudeEffort[] = ["low", "medium", "high", "xhigh", "max"];
// xhigh arrived with Opus 4.7.
const NO_XHIGH: readonly ClaudeEffort[] = ["low", "medium", "high", "max"];

const adaptive = (
    off: ThinkingOff,
    summarized = true,
    efforts: readonly ClaudeEffort[] = ALL_EFFORTS,
): ClaudeThinkingSpec => ({ thinking: "adaptive", summarized, efforts, off });

// Haiku 4.5 only thinks through `{type:"enabled", budget_tokens}`, and
// budget_tokens must stay below max_tokens — which the budget-reduction shaper
// shrinks turn by turn, so a fixed budget would turn into a 400 exactly when
// context is tight. Haiku 4.5 is Ye's cheap option; it runs without thinking,
// as it always has. It also rejects `effort`.
const NO_THINKING: ClaudeThinkingSpec = {
    thinking: "none",
    summarized: false,
    efforts: [],
    off: "omit",
};

const THINKING_SPECS: Readonly<Record<string, ClaudeThinkingSpec>> = {
    "claude-fable-5-2": adaptive("omit"),
    "claude-fable-5-1": adaptive("omit"),
    "claude-fable-5": adaptive("omit"),
    "claude-opus-5-6": adaptive("omit"),
    "claude-opus-5-5": adaptive("omit"),
    "claude-opus-5": adaptive("disabled"),
    "claude-opus-4-8": adaptive("disabled"),
    "claude-opus-4-7": adaptive("disabled"),
    // The 4.6 line summarizes by default and predates `display`; sending it
    // there buys nothing and risks a 400.
    "claude-opus-4-6": adaptive("disabled", false, NO_XHIGH),
    "claude-sonnet-4-6": adaptive("disabled", false, NO_XHIGH),
    "claude-sonnet-5-6": adaptive("omit"),
    "claude-sonnet-5-5": adaptive("between_tools"),
    "claude-sonnet-5": adaptive("disabled"),
    "claude-haiku-5-5": adaptive("disabled"),
    "claude-haiku-4-5": NO_THINKING,
};

// A model nobody has listed yet: anything from the 5 family on gets adaptive
// thinking with `omit` as its off mode, the one off mode no 5.x model rejects.
// Older unlisted ids (Sonnet 4.5, Opus 4.1, …) keep the request Ye always sent.
const FUTURE_MODEL: ClaudeThinkingSpec = adaptive("omit");

const baseId = (model: string): string => model.replace(/\[[^\]]*\]$/, "").replace(/-\d{8}$/, "");

export const thinkingSpecFor = (model: string): ClaudeThinkingSpec => {
    const listed = THINKING_SPECS[baseId(model)];
    if (listed) return listed;
    const v = parseClaudeVersion(model);
    if (v && (v.family === "fable" || v.major >= 5)) return FUTURE_MODEL;
    return NO_THINKING;
};

// Highest level the model accepts that does not exceed the one asked for, so
// `xhigh` on Opus 4.6 runs at `high` rather than failing the turn.
export const clampEffort = (
    requested: ClaudeEffort,
    supported: readonly ClaudeEffort[],
): ClaudeEffort | undefined => {
    const rank = ALL_EFFORTS.indexOf(requested);
    for (let i = rank; i >= 0; i--) {
        const level = ALL_EFFORTS[i];
        if (level !== undefined && supported.includes(level)) return level;
    }
    return supported[0];
};

export const isClaudeEffort = (value: unknown): value is ClaudeEffort =>
    typeof value === "string" && (ALL_EFFORTS as readonly string[]).includes(value);

// Server-side refusal fallbacks exist only for these models, and only on the
// Claude API itself.
const SERVER_FALLBACK_MODELS: ReadonlySet<string> = new Set([
    "claude-opus-5-6",
    "claude-opus-5-5",
    "claude-opus-5",
    "claude-sonnet-5-6",
    "claude-sonnet-5-5",
    "claude-fable-5-2",
    "claude-fable-5-1",
]);

export const supportsServerFallback = (model: string): boolean =>
    SERVER_FALLBACK_MODELS.has(baseId(model));
