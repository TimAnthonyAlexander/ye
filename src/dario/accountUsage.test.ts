import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAccountUsage, resetAccountUsage, withAccountUsage } from "./accountUsage.ts";
import type { PlanUsage, Seat } from "./usage.ts";

const NOW = 1_797_774_600_000;
const PROXY = "http://localhost:3456";
const dir = mkdtempSync(join(tmpdir(), "ye-account-usage-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const account = (alias: string, expiresAt = NOW + 3_600_000): void =>
    writeFileSync(
        join(dir, `${alias}.json`),
        JSON.stringify({ accessToken: `tok-${alias}`, expiresAt }),
    );

// The live shape, trimmed: five_hour with no session running, seven_day near the wall.
const ANTHROPIC = {
    five_hour: { utilization: 0, resets_at: null },
    seven_day: { utilization: 97, resets_at: "2026-12-23T03:00:00+00:00" },
    seven_day_opus: null,
};

const seat = (alias: string, readingAgeMs: number | null): Seat => ({
    provider: "claude",
    alias,
    windows: [
        { name: "5h", usedPercent: 72, resetAt: NOW - 36_000_000 },
        { name: "7d", usedPercent: 96, resetAt: Date.parse("2026-12-23T03:00:00Z") },
    ],
    limitReached: false,
    readingAgeMs,
    pace7d: null,
    pace7dReason: "stale-reading",
});

const usageOf = (...seats: Seat[]): PlanUsage => ({ seats, lead: { claude: "work" } });

const fakeFetch = (status = 200, body: unknown = ANTHROPIC) => {
    const calls: { url: string; auth: string | null }[] = [];
    const f = async (url: string, init?: RequestInit): Promise<Response> => {
        calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
        return new Response(JSON.stringify(body), { status });
    };
    return { calls, f };
};

beforeEach(() => resetAccountUsage());

describe("parseAccountUsage", () => {
    test("reads both windows, a null reset as null", () => {
        expect(parseAccountUsage(ANTHROPIC)).toEqual([
            { name: "5h", usedPercent: 0, resetAt: null },
            { name: "7d", usedPercent: 97, resetAt: Date.parse("2026-12-23T03:00:00Z") },
        ]);
    });

    test("a tier without a 5h limit lists the week alone; nothing usable is null", () => {
        expect(parseAccountUsage({ ...ANTHROPIC, five_hour: null })).toHaveLength(1);
        expect(parseAccountUsage({ error: { type: "rate_limit_error" } })).toBeNull();
    });
});

describe("withAccountUsage", () => {
    test("a stale seat gets Anthropic's reading with that seat's token", async () => {
        account("taa");
        const { calls, f } = fakeFetch();
        const out = await withAccountUsage(usageOf(seat("taa", 50_000_000)), PROXY, {
            fetch: f,
            now: NOW,
            accountsDir: dir,
        });
        expect(calls).toEqual([
            { url: "https://api.anthropic.com/api/oauth/usage", auth: "Bearer tok-taa" },
        ]);
        expect(out?.seats[0]?.windows.map((w) => w.usedPercent)).toEqual([0, 97]);
        expect(out?.seats[0]?.readingAgeMs).toBe(0);
    });

    test("a seat dario read recently is left alone and not asked about", async () => {
        account("work");
        const { calls, f } = fakeFetch();
        const fresh = seat("work", 2_000);
        const out = await withAccountUsage(usageOf(fresh), PROXY, {
            fetch: f,
            now: NOW,
            accountsDir: dir,
        });
        expect(calls).toHaveLength(0);
        expect(out?.seats[0]).toEqual(fresh);
    });

    test("asks at most every 5 minutes and keeps showing the reading meanwhile", async () => {
        account("taa");
        const { calls, f } = fakeFetch();
        const opts = { fetch: f, accountsDir: dir };
        await withAccountUsage(usageOf(seat("taa", 50_000_000)), PROXY, { ...opts, now: NOW });
        const later = await withAccountUsage(usageOf(seat("taa", 50_060_000)), PROXY, {
            ...opts,
            now: NOW + 60_000,
        });
        expect(calls).toHaveLength(1);
        expect(later?.seats[0]?.windows[1]?.usedPercent).toBe(97);
        expect(later?.seats[0]?.readingAgeMs).toBe(60_000);
        await withAccountUsage(usageOf(seat("taa", 50_301_000)), PROXY, {
            ...opts,
            now: NOW + 301_000,
        });
        expect(calls).toHaveLength(2);
    });

    test("a 429 keeps dario's reading and waits 15 minutes before asking again", async () => {
        account("taa");
        const { calls, f } = fakeFetch(429, { error: { type: "rate_limit_error" } });
        const opts = { fetch: f, accountsDir: dir };
        const stale = seat("taa", 50_000_000);
        expect(await withAccountUsage(usageOf(stale), PROXY, { ...opts, now: NOW })).toEqual(
            usageOf(stale),
        );
        await withAccountUsage(usageOf(stale), PROXY, { ...opts, now: NOW + 600_000 });
        expect(calls).toHaveLength(1);
        await withAccountUsage(usageOf(stale), PROXY, { ...opts, now: NOW + 901_000 });
        expect(calls).toHaveLength(2);
    });

    test("no account file, an expired token, or a remote dario sends nothing", async () => {
        account("old", NOW - 1);
        const { calls, f } = fakeFetch();
        const opts = { fetch: f, now: NOW, accountsDir: dir };
        await withAccountUsage(usageOf(seat("missing", null), seat("old", null)), PROXY, opts);
        await withAccountUsage(usageOf(seat("taa", null)), "http://lairner:3456", opts);
        await withAccountUsage(usageOf(seat("../taa", null)), PROXY, opts);
        expect(calls).toHaveLength(0);
    });
});
