import { homedir } from "node:os";
import { join } from "node:path";
import type { Fetcher } from "./install.ts";
import type { PlanUsage, SeatWindow } from "./usage.ts";

// dario learns a Claude seat's usage only from responses it serves, so the seat
// it routes away from keeps a reading from whenever it last served one. For such
// a seat Ye asks Anthropic's usage endpoint (the one Claude Code's /usage and the
// Claude app read; no model call, no quota) with the access token dario keeps
// fresh in ~/.dario/accounts/<alias>.json. The token is only read, never
// refreshed: refreshing it would log dario's own copy out.
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const STALE_MS = 10 * 60_000;
const SUCCESS_GAP_MS = 5 * 60_000;
const FAILURE_GAP_MS = 15 * 60_000;
const TIMEOUT_MS = 3_000;
const ALIAS = /^[A-Za-z0-9][A-Za-z0-9_\-.]{0,63}$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const defaultAccountsDir = (): string => join(homedir(), ".dario", "accounts");

interface Reading {
    readonly at: number;
    readonly windows: readonly SeatWindow[];
}

const readings = new Map<string, Reading>();
const nextTry = new Map<string, number>();

export const resetAccountUsage = (): void => {
    readings.clear();
    nextTry.clear();
};

const WINDOWS = [
    ["five_hour", "5h"],
    ["seven_day", "7d"],
] as const;

export const parseAccountUsage = (body: unknown): readonly SeatWindow[] | null => {
    if (typeof body !== "object" || body === null) return null;
    const windows: SeatWindow[] = [];
    for (const [key, name] of WINDOWS) {
        const w = (body as Record<string, unknown>)[key];
        if (typeof w !== "object" || w === null) continue;
        const used = (w as Record<string, unknown>)["utilization"];
        if (typeof used !== "number" || !Number.isFinite(used)) continue;
        const resets = (w as Record<string, unknown>)["resets_at"];
        const resetAt = typeof resets === "string" ? Date.parse(resets) : NaN;
        windows.push({
            name,
            usedPercent: used,
            resetAt: Number.isFinite(resetAt) ? resetAt : null,
        });
    }
    return windows.length > 0 ? windows : null;
};

const accessToken = async (dir: string, alias: string, now: number): Promise<string | null> => {
    if (!ALIAS.test(alias)) return null;
    try {
        const raw = (await Bun.file(join(dir, `${alias}.json`)).json()) as Record<string, unknown>;
        const token = raw["accessToken"];
        const expiresAt = raw["expiresAt"];
        if (typeof token !== "string" || token === "") return null;
        if (typeof expiresAt === "number" && expiresAt < now + 60_000) return null;
        return token;
    } catch {
        return null;
    }
};

const fetchReading = async (
    alias: string,
    opts: { fetch: Fetcher; accountsDir: string; now: number },
): Promise<readonly SeatWindow[] | null> => {
    const token = await accessToken(opts.accountsDir, alias, opts.now);
    if (token === null) return null;
    try {
        const res = await opts.fetch(USAGE_URL, {
            headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) return null;
        return parseAccountUsage(await res.json());
    } catch {
        return null;
    }
};

const isLoopback = (url: string): boolean => {
    try {
        return LOOPBACK.has(new URL(url).hostname);
    } catch {
        return false;
    }
};

// Replaces a Claude seat's windows with Anthropic's own reading when that is
// newer than dario's. Only for a dario on this machine, whose account files are
// the ones on this disk. At most one request per seat every 5 minutes, 15 after
// a failure, since the endpoint answers 429 when leaned on.
export const withAccountUsage = async (
    usage: PlanUsage | null,
    proxyUrl: string,
    opts: { fetch?: Fetcher; now?: number; accountsDir?: string } = {},
): Promise<PlanUsage | null> => {
    if (usage === null || !isLoopback(proxyUrl)) return usage;
    const now = opts.now ?? Date.now();
    const f = opts.fetch ?? ((url, init) => fetch(url, init));
    const accountsDir = opts.accountsDir ?? defaultAccountsDir();
    const stale = usage.seats.filter(
        (s) => s.provider === "claude" && (s.readingAgeMs === null || s.readingAgeMs > STALE_MS),
    );
    await Promise.all(
        stale.map(async (seat) => {
            if (now < (nextTry.get(seat.alias) ?? 0)) return;
            const windows = await fetchReading(seat.alias, { fetch: f, accountsDir, now });
            nextTry.set(seat.alias, now + (windows !== null ? SUCCESS_GAP_MS : FAILURE_GAP_MS));
            if (windows !== null) readings.set(seat.alias, { at: now, windows });
        }),
    );
    return {
        ...usage,
        seats: usage.seats.map((seat) => {
            const reading = seat.provider === "claude" ? readings.get(seat.alias) : undefined;
            if (reading === undefined) return seat;
            const age = now - reading.at;
            if (seat.readingAgeMs !== null && seat.readingAgeMs <= age) return seat;
            return { ...seat, windows: reading.windows, readingAgeMs: age };
        }),
    };
};
