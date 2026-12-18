import type { PermissionMode } from "../config/index.ts";
import { colorDepth, type Role, theme } from "../ui/theme.ts";
import { SCANNER_CELLS, scannerLine } from "./scanner.ts";

export interface Segment {
    readonly text: string;
    readonly role?: Role;
    // A computed colour, for gradients no role names; wins over `role`.
    readonly color?: string;
    readonly dim?: boolean;
    readonly bold?: boolean;
}

export type Line = readonly Segment[];

export interface StatusPart {
    readonly id: string;
    // Higher survives longer. Ties shorten and drop later-in-the-list first.
    readonly priority: number;
    readonly must?: boolean;
    readonly full: Line;
    // null: the part has no short form, so shortening it drops it (a `must`
    // part with no short form is left whole).
    readonly short: Line | null;
}

type Form = "full" | "short" | "drop";

const SEPARATOR: Segment = { text: " · ", dim: true };

export const lineWidth = (line: Line): number =>
    line.reduce((n, s) => n + Bun.stringWidth(s.text), 0);

const assemble = (parts: readonly StatusPart[], forms: readonly Form[]): Line => {
    const out: Segment[] = [];
    parts.forEach((p, i) => {
        const form = forms[i];
        const body = form === "full" ? p.full : form === "short" ? p.short : null;
        if (body === null || body.length === 0) return;
        if (out.length > 0) out.push(SEPARATOR);
        out.push(...body);
    });
    return out;
};

// Shortening order: lowest priority first; on a tie the part further right
// goes first, so the table order in the plan reads as the tie-break.
const byPriority = (parts: readonly StatusPart[]): readonly number[] =>
    parts
        .map((p, i) => ({ p, i }))
        .sort((a, b) => a.p.priority - b.p.priority || b.i - a.i)
        .map(({ i }) => i);

// One line: everything full; then each part takes its short form from the
// lowest priority up (a part without one drops); then whatever is left drops
// from the lowest priority up. `must` parts never drop. Stops at the first
// state that fits, so the cheapest loss always wins.
export const fitLine = (parts: readonly StatusPart[], width: number): Line => {
    const forms: Form[] = parts.map(() => "full");
    const fits = (): boolean => lineWidth(assemble(parts, forms)) <= width;
    if (fits()) return assemble(parts, forms);
    const order = byPriority(parts);
    for (const i of order) {
        const p = parts[i];
        if (p === undefined) continue;
        if (p.short !== null) forms[i] = "short";
        else if (!p.must) forms[i] = "drop";
        else continue;
        if (fits()) return assemble(parts, forms);
    }
    for (const i of order) {
        const p = parts[i];
        if (p === undefined || p.must || forms[i] === "drop") continue;
        forms[i] = "drop";
        if (fits()) return assemble(parts, forms);
    }
    return assemble(parts, forms);
};

export const formatPct = (pct: number): string => {
    if (pct < 1) return "0%";
    return `${Math.round(pct)}%`;
};

export const usageRole = (pct: number): Role => {
    if (pct < 50) return "success";
    if (pct < 75) return "warning";
    if (pct < 90) return "caution";
    return "danger";
};

export const formatUsd = (n: number): string => {
    if (n < 0.01) return `$${n.toFixed(4)}`;
    if (n < 1) return `$${n.toFixed(3)}`;
    if (n < 100) return `$${n.toFixed(2)}`;
    return `$${Math.round(n)}`;
};

// Cents are as fine as a running total needs; /cost keeps the sub-cent detail.
export const formatBarUsd = (n: number): string => {
    if (n < 0.01) return "<$0.01";
    if (n < 100) return `$${n.toFixed(2)}`;
    return `$${Math.round(n)}`;
};

// Registry labels end in a provider note — "Opus 5.5 (Subscription)" — that
// the provider beside it already says.
export const displayModel = (label: string): string => label.replace(/\s*\([^)]*\)\s*$/, "");

// Words that name who makes a model rather than which model it is.
const VENDOR_WORDS: ReadonlySet<string> = new Set([
    "anthropic",
    "claude",
    "deepseek",
    "google",
    "meta",
    "mistralai",
    "openai",
    "qwen",
    "x-ai",
]);

// A raw id with no registry label: the provider prefix, the vendor word and
// the alias/date noise go, and the family and version stay, so
// `claude-opus-4-8` is `opus-4-8` and `~google/gemini-flash-latest` is
// `gemini-flash`. Initials of an id ("C4", "GGFL") named nothing.
const shortModelId = (id: string): string => {
    const bare = id
        .replace(/^~/, "")
        .replace(/^.*\//, "")
        .replace(/^codex:/, "")
        .replace(/\[[^\]]*\]$/, "")
        .replace(/-(latest|preview|\d{8})$/i, "");
    const words = bare.split("-");
    while (words.length > 1 && VENDOR_WORDS.has(words[0]!.toLowerCase())) words.shift();
    const short = words.join("-");
    return short.length >= 2 && short.length < id.length ? short : id;
};

// "Opus 5.5" → "O5.5", "GPT-6.2 Sol" → "G6.2". Without a version number, the
// initials of up to four words. A raw id goes through shortModelId instead.
export const shortModel = (label: string): string => {
    if (!/\s/.test(label.trim())) return shortModelId(label.trim());
    const words = displayModel(label)
        .split(/[\s\-_/·~:]+/)
        .filter((w) => w.length > 0);
    const version = words.find((w) => /^\d/.test(w));
    const first = words.find((w) => /^[a-z]/i.test(w));
    if (version !== undefined && first !== undefined) {
        return `${first[0]?.toUpperCase() ?? ""}${version}`;
    }
    const initials = words
        .filter((w) => /^[a-z]/i.test(w))
        .map((w) => w[0]?.toUpperCase() ?? "")
        .join("");
    return initials.length > 0 ? initials.slice(0, 4) : displayModel(label).slice(0, 6);
};

// The bar's percentage is of the compaction trigger, the same denominator
// /context uses, so the two can never disagree.
export const contextPct = (
    usedTokens: number,
    contextWindow: number,
    threshold: number,
): number | null => {
    const trigger = contextWindow * threshold;
    return trigger > 0 ? (usedTokens / trigger) * 100 : null;
};

export interface SessionCost {
    readonly usd: number;
    readonly apiEquivalentUsd: number;
}

export const NO_COST: SessionCost = { usd: 0, apiEquivalentUsd: 0 };

const SUBSCRIPTION_PROVIDERS: readonly string[] = ["dario", "dario-openai"];

// A subscription has no per-token bill, so its cost is what the metered API
// would have charged, labelled as such — or hidden, per ui.showApiEquivalentCost.
export const statusCost = (
    providerId: string,
    cost: SessionCost,
    showApiEquivalent: boolean | undefined,
): { readonly costUsd: number | null; readonly costIsApiEquivalent: boolean } => {
    if (!SUBSCRIPTION_PROVIDERS.includes(providerId)) {
        return { costUsd: cost.usd, costIsApiEquivalent: false };
    }
    return {
        costUsd: showApiEquivalent === false ? null : cost.apiEquivalentUsd,
        costIsApiEquivalent: true,
    };
};

export const MODE_ROLE: Readonly<Record<PermissionMode, Role>> = {
    NORMAL: "modeNormal",
    AUTO: "modeAuto",
    PLAN: "modePlan",
};

// The last row of the composer: what the prompt is sent with on the left, what
// is going on in the conversation on the right.
export interface ComposerInput {
    readonly mode: PermissionMode;
    readonly providerId: string;
    readonly modelLabel: string;
    // Percent of the compaction trigger, as /context reports it. Null before
    // the context window is known.
    readonly contextPct: number | null;
    readonly streaming: boolean;
    // Clock time for the working scanner; only read while streaming.
    readonly animationMs?: number;
    readonly queuedCount: number;
    readonly bgTaskCount: number;
    readonly monitorCount: number;
    // How long the active /goal has run, already formatted; null without one.
    readonly goalAge: string | null;
}

export interface ComposerLine {
    readonly left: Line;
    readonly right: Line;
}

const GAP = 2;

export const composerParts = (
    s: ComposerInput,
): { readonly left: readonly StatusPart[]; readonly right: readonly StatusPart[] } => {
    const left: StatusPart[] = [
        {
            id: "mode",
            priority: 100,
            must: true,
            full: [{ text: s.mode, role: MODE_ROLE[s.mode], bold: true }],
            short: [{ text: s.mode[0] ?? "", role: MODE_ROLE[s.mode], bold: true }],
        },
        {
            id: "model",
            priority: 100,
            must: true,
            full: [{ text: displayModel(s.modelLabel) }, { text: ` · ${s.providerId}`, dim: true }],
            short: [{ text: shortModel(s.modelLabel) }],
        },
    ];
    const right: StatusPart[] = [];
    if (s.streaming) {
        const scanner = (cells: number): Line =>
            scannerLine(
                s.animationMs ?? 0,
                cells,
                colorDepth,
                theme[MODE_ROLE[s.mode]],
                theme.surface,
            );
        right.push({
            id: "working",
            priority: 20,
            full: scanner(SCANNER_CELLS),
            short: scanner(SCANNER_CELLS / 2),
        });
    }
    if (s.goalAge !== null) {
        right.push({
            id: "goal",
            priority: 75,
            full: [{ text: `◎ goal ${s.goalAge}`, role: "accent" }],
            short: [{ text: "◎", role: "accent" }],
        });
    }
    if (s.queuedCount > 0) {
        right.push({
            id: "queued",
            priority: 70,
            full: [{ text: `+${s.queuedCount} queued`, role: "accent" }],
            short: [{ text: `+${s.queuedCount}`, role: "accent" }],
        });
    }
    if (s.bgTaskCount > 0) {
        right.push({
            id: "bg",
            priority: 30,
            full: [{ text: `${s.bgTaskCount} bg`, dim: true }],
            short: null,
        });
    }
    if (s.monitorCount > 0) {
        right.push({
            id: "monitors",
            priority: 30,
            full: [{ text: `${s.monitorCount} mon`, dim: true }],
            short: null,
        });
    }
    if (s.contextPct !== null) {
        const role = usageRole(s.contextPct);
        const pctSeg =
            role === "caution" || role === "danger"
                ? { text: formatPct(s.contextPct), role }
                : { text: formatPct(s.contextPct), dim: true };
        right.push({
            id: "context",
            priority: 80,
            full: [{ text: "ctx ", dim: true }, pctSeg],
            short: [pctSeg],
        });
    }
    return { left, right };
};

// The left side stays whole while it can; the right shortens into what is left.
export const composerLine = (s: ComposerInput, width: number): ComposerLine => {
    const { left, right } = composerParts(s);
    const whole = fitLine(left, Number.POSITIVE_INFINITY);
    const leftLine = lineWidth(whole) + GAP <= width ? whole : fitLine(left, width);
    return { left: leftLine, right: fitLine(right, width - lineWidth(leftLine) - GAP) };
};

// Under the composer, on the left: where you are, the session's cost, and an
// update waiting.
export interface FooterInput {
    readonly cwd: string;
    readonly branch: string | null;
    readonly dirty: boolean;
    readonly costUsd: number | null;
    // True on a subscription: the cost is what the API would have charged.
    readonly costIsApiEquivalent: boolean;
    readonly update: { readonly current: string; readonly latest: string } | null;
}

export const placeLine = (s: FooterInput): Line => [
    { text: s.cwd, dim: true },
    ...(s.branch === null
        ? []
        : [
              { text: " on ", dim: true },
              { text: s.branch },
              ...(s.dirty ? [{ text: " ●", role: "warning" as const }] : []),
          ]),
];

// Kept quiet: on a subscription it is what the API would have charged, a
// figure for interest rather than a bill.
export const costLine = (s: FooterInput): Line | null =>
    s.costUsd === null || s.costUsd <= 0
        ? null
        : [
              {
                  text: `${s.costIsApiEquivalent ? "≈" : ""}${formatBarUsd(s.costUsd)}`,
                  role: "muted",
                  dim: true,
              },
          ];

export const updateLine = (s: FooterInput): Line | null =>
    s.update === null
        ? null
        : [{ text: `update ${s.update.latest} · ye --update`, role: "accent" }];
