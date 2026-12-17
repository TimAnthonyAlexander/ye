import type { PermissionMode } from "../config/index.ts";
import type { Role } from "../ui/theme.ts";

export interface Segment {
    readonly text: string;
    readonly role?: Role;
    readonly dim?: boolean;
    readonly bold?: boolean;
}

export type Line = readonly Segment[];

export interface StatusPart {
    readonly id: string;
    // Higher survives longer. Ties shorten and drop later-in-the-list first.
    readonly priority: number;
    readonly must?: boolean;
    // Which line the part sits on when the bar needs two.
    readonly row: 0 | 1;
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

// One line when everything fits whole; otherwise two (each part on its `row`),
// each shortened on its own. S9 (choosing one or two lines more cleverly) is
// deferred.
export const layoutStatus = (parts: readonly StatusPart[], width: number): readonly Line[] => {
    const single = assemble(
        parts,
        parts.map(() => "full"),
    );
    if (lineWidth(single) <= width) return [single];
    return [0, 1]
        .map((row) =>
            fitLine(
                parts.filter((p) => p.row === row),
                width,
            ),
        )
        .filter((line) => line.length > 0);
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

export const bar = (pct: number, cells: number): string => {
    const filled = Math.max(0, Math.min(cells, Math.round((pct / 100) * cells)));
    return "▓".repeat(filled) + "░".repeat(cells - filled);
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

export interface StatusInput {
    readonly mode: PermissionMode;
    readonly providerId: string;
    readonly modelLabel: string;
    // Percent of the compaction trigger, as /context reports it. Null before
    // the context window is known.
    readonly contextPct: number | null;
    readonly costUsd: number | null;
    // True on a subscription: the cost is what the API would have charged.
    readonly costIsApiEquivalent: boolean;
    readonly branch: string | null;
    readonly dirty: boolean;
    readonly cwd: string;
    readonly streaming: boolean;
    readonly queuedCount: number;
    readonly bgTaskCount: number;
    readonly monitorCount: number;
    // How long the active /goal has run, already formatted; null without one.
    readonly goalAge: string | null;
    readonly update: { readonly current: string; readonly latest: string } | null;
}

export const buildStatusParts = (s: StatusInput): readonly StatusPart[] => {
    const parts: StatusPart[] = [
        {
            id: "mode",
            priority: 100,
            must: true,
            row: 0,
            full: [{ text: s.mode, role: MODE_ROLE[s.mode], bold: true }],
            short: [{ text: s.mode[0] ?? "", role: MODE_ROLE[s.mode], bold: true }],
        },
        {
            id: "model",
            priority: 100,
            must: true,
            row: 0,
            full: [{ text: displayModel(s.modelLabel) }, { text: ` · ${s.providerId}`, dim: true }],
            short: [{ text: shortModel(s.modelLabel) }],
        },
    ];
    if (s.contextPct !== null) {
        const role = usageRole(s.contextPct);
        const pct = formatPct(s.contextPct);
        parts.push({
            id: "context",
            priority: 80,
            row: 0,
            // No bar here: the plan block below draws its bars in an aligned
            // table, and a bar at a column set by the mode and model lengths
            // landed beside those and read as misaligned.
            full: [
                { text: "ctx ", dim: true },
                { text: pct, role },
            ],
            short: [{ text: pct, role }],
        });
    }
    if (s.goalAge !== null) {
        parts.push({
            id: "goal",
            priority: 75,
            row: 0,
            full: [{ text: `◎ goal ${s.goalAge}`, role: "accent" }],
            short: [{ text: "◎", role: "accent" }],
        });
    }
    if (s.queuedCount > 0) {
        parts.push({
            id: "queued",
            priority: 70,
            row: 0,
            full: [{ text: `+${s.queuedCount} queued`, role: "accent" }],
            short: [{ text: `+${s.queuedCount}`, role: "accent" }],
        });
    }
    if (s.costUsd !== null && s.costUsd > 0) {
        const text = s.costIsApiEquivalent
            ? `≈${formatBarUsd(s.costUsd)} API`
            : formatBarUsd(s.costUsd);
        parts.push({ id: "cost", priority: 40, row: 0, full: [{ text, dim: true }], short: null });
    }
    if (s.bgTaskCount > 0) {
        parts.push({
            id: "bg",
            priority: 30,
            row: 0,
            full: [{ text: `${s.bgTaskCount} bg`, dim: true }],
            short: null,
        });
    }
    if (s.monitorCount > 0) {
        parts.push({
            id: "monitors",
            priority: 30,
            row: 0,
            full: [{ text: `${s.monitorCount} mon`, dim: true }],
            short: null,
        });
    }
    if (s.streaming) {
        parts.push({
            id: "streaming",
            priority: 20,
            row: 0,
            full: [{ text: "streaming", role: "warning" }],
            short: null,
        });
    }
    parts.push({
        id: "cwd",
        priority: 10,
        row: 1,
        full: [{ text: s.cwd, dim: true }],
        short: null,
    });
    if (s.branch !== null) {
        const dot: Segment = { text: "●", role: "warning" };
        parts.push({
            id: "branch",
            priority: 35,
            row: 1,
            full: s.dirty
                ? [{ text: `${s.branch} `, dim: true }, dot]
                : [{ text: s.branch, dim: true }],
            short: s.dirty ? [dot] : null,
        });
    }
    if (s.update !== null) {
        parts.push({
            id: "update",
            priority: 15,
            row: 1,
            full: [
                {
                    text: `update ${s.update.current} → ${s.update.latest} (ye --update)`,
                    role: "accent",
                },
            ],
            short: [{ text: `update ${s.update.latest}`, role: "accent" }],
        });
    }
    return parts;
};
