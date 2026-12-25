import { describe, expect, test } from "bun:test";
import type { Fetcher } from "./install.ts";
import { adminEnv, adminTokenFor, primeAccounts } from "./prime.ts";

const BASE = "http://localhost:3456";
const HOUR = 3_600_000;

// A dario that learns an account's reset only from a request pinned to it.
const fakeDario = (
    strategy: string,
    resets: Record<string, number>,
    opts: { read?: readonly string[]; failing?: readonly string[] } = {},
) => {
    const read = new Set(opts.read ?? []);
    const pinned: string[] = [];
    const fetch: Fetcher = async (url, init) => {
        if (url === `${BASE}/accounts`) {
            return Response.json({
                strategy,
                accounts: Object.keys(resets).map((alias) => ({
                    alias,
                    lastObservedAt: read.has(alias) ? 1 : null,
                    reset7dInMs: read.has(alias) ? resets[alias] : null,
                })),
            });
        }
        const headers = init?.headers as Record<string, string>;
        if (headers["x-dario-admin-token"] !== "tok") return new Response("{}", { status: 403 });
        const alias = headers["x-dario-account"]!;
        pinned.push(alias);
        if (opts.failing?.includes(alias)) return new Response("{}", { status: 401 });
        read.add(alias);
        return new Response("{}");
    };
    return { fetch, pinned };
};

describe("primeAccounts", () => {
    test("reads every unread account and names the one that resets soonest", async () => {
        const dario = fakeDario("expiring-first", { taa: 101 * HOUR, work: 14.4 * HOUR });
        const note = await primeAccounts(BASE, "tok", { fetch: dario.fetch });
        expect(dario.pinned.sort()).toEqual(["taa", "work"]);
        expect(note).toBe("New chats use work first: its week resets soonest, in 14h.");
    });

    test("an account that was read already is not asked again", async () => {
        const dario = fakeDario(
            "expiring-first",
            { taa: 101 * HOUR, work: 14 * HOUR },
            { read: ["taa"] },
        );
        await primeAccounts(BASE, "tok", { fetch: dario.fetch });
        expect(dario.pinned).toEqual(["work"]);
    });

    test("an account that cannot answer is named", async () => {
        const dario = fakeDario(
            "expiring-first",
            { taa: 101 * HOUR, work: 14 * HOUR },
            { failing: ["work"] },
        );
        expect(await primeAccounts(BASE, "tok", { fetch: dario.fetch })).toBe(
            [
                "New chats use taa first: its week resets soonest, in 4d.",
                "No weekly reset time for work yet; dario uses accounts without one last.",
            ].join("\n"),
        );
    });

    test("other strategies do not order by reset, so nothing is spent on them", async () => {
        const dario = fakeDario("headroom", { taa: 101 * HOUR, work: 14 * HOUR });
        expect(await primeAccounts(BASE, "tok", { fetch: dario.fetch })).toBeNull();
        expect(dario.pinned).toEqual([]);
    });

    test("a proxy that does not answer is no error", async () => {
        const fetch: Fetcher = async () => {
            throw new Error("ECONNREFUSED");
        };
        expect(await primeAccounts(BASE, "tok", { fetch })).toBeNull();
    });
});

describe("adminTokenFor", () => {
    test("one account needs no admin mode", () => {
        expect(adminTokenFor(1)).toBeNull();
        expect(adminEnv(null)).toEqual({});
    });

    test("several accounts get a token", () => {
        expect(adminTokenFor(2)!.length).toBeGreaterThan(8);
    });
});
