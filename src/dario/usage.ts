import type { Config } from "../config/index.ts";
import { resolveApiKey } from "../providers/apiKey.ts";
import type { Fetcher } from "./install.ts";

// GET /usage on dario: every seat's measured 5h / 7d utilisation, as dario
// read it off the rate-limit headers of responses it served (and, for a
// ChatGPT seat, its own background reads). Nothing goes upstream for it. Ye
// renders these numbers as dario's and adds none of its own — a client-side
// billing verdict is exactly the kind of claim that goes stale.
export type SeatProvider = "claude" | "codex";

export interface SeatWindow {
    readonly name: string;
    readonly usedPercent: number;
    readonly resetAt: number | null;
}

export interface Seat {
    readonly provider: SeatProvider;
    readonly alias: string;
    readonly windows: readonly SeatWindow[];
    readonly limitReached: boolean;
    readonly readingAgeMs: number | null;
    readonly pace7d: number | null;
    readonly pace7dReason: string | null;
}

export interface PlanUsage {
    readonly seats: readonly Seat[];
    readonly lead: Readonly<Partial<Record<SeatProvider, string | null>>>;
}

const USAGE_TIMEOUT_MS = 1_500;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

const parseWindow = (raw: unknown): SeatWindow | null => {
    if (typeof raw !== "object" || raw === null) return null;
    const w = raw as Record<string, unknown>;
    const name = str(w["name"]);
    const used = num(w["usedPercent"]);
    if (name === null || used === null) return null;
    return { name, usedPercent: used, resetAt: num(w["resetAt"]) };
};

const parseSeat = (raw: unknown): Seat | null => {
    if (typeof raw !== "object" || raw === null) return null;
    const s = raw as Record<string, unknown>;
    const provider = s["provider"];
    const alias = str(s["alias"]);
    if ((provider !== "claude" && provider !== "codex") || alias === null) return null;
    const windows = Array.isArray(s["windows"])
        ? s["windows"].map(parseWindow).filter((w): w is SeatWindow => w !== null)
        : [];
    return {
        provider,
        alias,
        windows,
        limitReached: s["limitReached"] === true,
        readingAgeMs: num(s["readingAgeMs"]),
        pace7d: num(s["pace7d"]),
        pace7dReason: str(s["pace7dReason"]),
    };
};

export const parsePlanUsage = (body: unknown): PlanUsage | null => {
    if (typeof body !== "object" || body === null) return null;
    const b = body as Record<string, unknown>;
    if (!Array.isArray(b["seats"])) return null;
    const seats = b["seats"].map(parseSeat).filter((s): s is Seat => s !== null);
    const lead: Partial<Record<SeatProvider, string | null>> = {};
    const summary = b["summary"];
    if (typeof summary === "object" && summary !== null) {
        for (const p of ["claude", "codex"] as const) {
            const entry = (summary as Record<string, unknown>)[p];
            if (typeof entry === "object" && entry !== null) {
                lead[p] = str((entry as Record<string, unknown>)["lead"]);
            }
        }
    }
    return { seats, lead };
};

// Null on anything but a parsable answer: a proxy that is down, keyed against
// us, or older than the endpoint (a 403/404) simply has nothing to show.
export const fetchPlanUsage = async (
    proxyUrl: string,
    opts: { fetch?: Fetcher; apiKey?: string; timeoutMs?: number } = {},
): Promise<PlanUsage | null> => {
    const f = opts.fetch ?? ((url, init) => fetch(url, init));
    try {
        const res = await f(`${proxyUrl.replace(/\/+$/, "")}/usage`, {
            headers: opts.apiKey ? { "x-api-key": opts.apiKey } : {},
            signal: AbortSignal.timeout(opts.timeoutMs ?? USAGE_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        return parsePlanUsage(await res.json());
    } catch {
        return null;
    }
};

export const seatProviderFor = (providerId: string): SeatProvider | null =>
    providerId === "dario" ? "claude" : providerId === "dario-openai" ? "codex" : null;

const formatReset = (resetAt: number | null, now: number): string => {
    if (resetAt === null) return "";
    const ms = Math.max(0, resetAt - now);
    const h = Math.floor(ms / 3_600_000);
    if (h >= 48) return ` (resets in ${Math.round(h / 24)}d)`;
    if (h >= 1) return ` (resets in ${h}h)`;
    return ` (resets in ${Math.max(1, Math.round(ms / 60_000))}m)`;
};

const formatPace = (seat: Seat): string => {
    if (seat.pace7d !== null) {
        const rounded = Math.round(seat.pace7d);
        return `pace ${rounded > 0 ? "+" : ""}${rounded}%`;
    }
    return seat.pace7dReason !== null ? `pace n/a (${seat.pace7dReason})` : "";
};

const windowText = (w: SeatWindow): string => `${w.name} ${Math.round(w.usedPercent)}%`;

const seatsOf = (usage: PlanUsage, provider: SeatProvider): readonly Seat[] =>
    usage.seats.filter((s) => s.provider === provider);

const leadSeat = (usage: PlanUsage, provider: SeatProvider): Seat | undefined => {
    const seats = seatsOf(usage, provider);
    const lead = usage.lead[provider];
    return seats.find((s) => s.alias === lead) ?? seats[0];
};

// Multi-line, one row per seat, for /status and /usage.
export const planUsageLines = (
    usage: PlanUsage | null,
    provider: SeatProvider,
    now: number = Date.now(),
): readonly string[] => {
    const title = `Plan headroom (as reported by dario GET /usage, ${provider === "claude" ? "Claude" : "ChatGPT"} seats)`;
    if (usage === null)
        return [
            title,
            "  dario did not answer GET /usage (down, keyed, or older than the endpoint)",
        ];
    const seats = seatsOf(usage, provider);
    if (seats.length === 0) return [title, "  no seats"];
    const lead = usage.lead[provider];
    const lines = [title];
    for (const seat of seats) {
        const marker = seat.alias === lead ? "*" : " ";
        const parts: string[] = [];
        if (seat.readingAgeMs === null) {
            parts.push("no reading yet");
        } else if (seat.windows.length === 0) {
            parts.push("no usage reported");
        } else {
            for (const w of seat.windows)
                parts.push(`${windowText(w)}${formatReset(w.resetAt, now)}`);
        }
        const pace = formatPace(seat);
        if (pace) parts.push(pace);
        if (seat.limitReached) parts.push("limit reached");
        lines.push(`  ${marker}${seat.alias.padEnd(14)}${parts.join(" · ")}`);
    }
    if (lead === null) lines.push("  every seat is parked or cooling");
    return lines;
};

// The lead seat in a few characters, for the status bar.
export const planUsageCompact = (
    usage: PlanUsage | null,
    provider: SeatProvider,
): string | null => {
    if (usage === null) return null;
    const seat = leadSeat(usage, provider);
    if (!seat || seat.windows.length === 0) return null;
    const parts = seat.windows.map(windowText);
    if (seat.pace7d !== null) {
        const rounded = Math.round(seat.pace7d);
        parts.push(`pace ${rounded > 0 ? "+" : ""}${rounded}%`);
    }
    if (seat.limitReached) parts.push("limit");
    return parts.join(" ");
};

// At most one /usage read a minute, shared by the status bar and the commands.
// A read in flight is joined, never duplicated, and nothing awaits it on the
// turn path.
const REFRESH_MS = 60_000;
let cached: { at: number; url: string; usage: PlanUsage | null } | null = null;
let inflight: Promise<PlanUsage | null> | null = null;

export const readPlanUsage = async (
    proxyUrl: string,
    opts: { fetch?: Fetcher; apiKey?: string; now?: number; force?: boolean } = {},
): Promise<PlanUsage | null> => {
    const now = opts.now ?? Date.now();
    if (!opts.force && cached !== null && cached.url === proxyUrl && now - cached.at < REFRESH_MS) {
        return cached.usage;
    }
    if (inflight !== null) return inflight;
    inflight = fetchPlanUsage(proxyUrl, opts)
        .then((usage) => {
            cached = { at: now, url: proxyUrl, usage };
            return usage;
        })
        .finally(() => {
            inflight = null;
        });
    return inflight;
};

export const resetPlanUsageCache = (): void => {
    cached = null;
    inflight = null;
};

export interface PlanTarget {
    readonly provider: SeatProvider;
    readonly proxyUrl: string;
    readonly apiKey?: string;
}

// Null for every provider that is not served by dario.
export const planTargetFor = (config: Config, providerId: string): PlanTarget | null => {
    const provider = seatProviderFor(providerId);
    const provCfg = config.providers[providerId];
    if (provider === null || !provCfg) return null;
    const apiKey = resolveApiKey(provCfg);
    return { provider, proxyUrl: provCfg.baseUrl, ...(apiKey ? { apiKey } : {}) };
};

export const planHeadroomLines = async (
    config: Config,
    providerId: string,
): Promise<readonly string[]> => {
    const target = planTargetFor(config, providerId);
    if (target === null) return [];
    const usage = await readPlanUsage(target.proxyUrl, {
        ...(target.apiKey ? { apiKey: target.apiKey } : {}),
    });
    return planUsageLines(usage, target.provider);
};
