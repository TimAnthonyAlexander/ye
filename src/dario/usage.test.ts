import { beforeEach, describe, expect, test } from "bun:test";
import { fetchChatGptSeats } from "./accounts.ts";
import { parsePlanUsage, planUsageLines, readPlanUsage, resetPlanUsageCache } from "./usage.ts";

const NOW = 1_797_163_200_000;

// The documented shape (dario docs/limits-and-pace.md).
const BODY = {
    generatedAt: NOW,
    paceMaxReadingAgeMs: 3_600_000,
    seats: [
        {
            provider: "claude",
            alias: "work",
            status: "allowed",
            windows: [
                { name: "5h", windowMinutes: 300, usedPercent: 42, resetAt: NOW + 7_200_000 },
                { name: "7d", windowMinutes: 10080, usedPercent: 40, resetAt: NOW + 302_400_000 },
            ],
            limitReached: null,
            readingAgeMs: 60_000,
            pace7d: 52.5,
            pace7dReason: null,
        },
        {
            provider: "claude",
            alias: "spare",
            windows: [],
            limitReached: null,
            readingAgeMs: null,
            pace7d: null,
            pace7dReason: "no-reading",
        },
        {
            provider: "codex",
            alias: "me",
            windows: [{ name: "5h", usedPercent: 3, resetAt: null }],
            limitReached: true,
            readingAgeMs: 300_000,
            pace7d: null,
            pace7dReason: "no-weekly-window",
        },
    ],
    summary: {
        claude: { seats: 2, withPace: 1, lead: "work" },
        codex: { seats: 1, withPace: 0, lead: "me" },
    },
};

const fakeFetch = (status: number, body: unknown) => {
    const urls: string[] = [];
    const f = async (url: string): Promise<Response> => {
        urls.push(url);
        return new Response(JSON.stringify(body), { status });
    };
    return { urls, f };
};

describe("parsePlanUsage", () => {
    test("reads seats, windows, pace and the lead seat", () => {
        const usage = parsePlanUsage(BODY);
        expect(usage?.seats).toHaveLength(3);
        expect(usage?.lead).toEqual({ claude: "work", codex: "me" });
        expect(usage?.seats[0]?.windows[1]).toEqual({
            name: "7d",
            usedPercent: 40,
            resetAt: NOW + 302_400_000,
        });
    });

    test("anything without a seats array is no answer", () => {
        expect(parsePlanUsage({ error: "forbidden" })).toBeNull();
    });
});

describe("planUsageLines", () => {
    test("one row per seat of the provider, lead marked, attributed to dario", () => {
        const lines = planUsageLines(parsePlanUsage(BODY), "claude", NOW);
        expect(lines[0]).toContain("as reported by dario");
        expect(lines[1]).toContain("*work");
        expect(lines[1]).toContain("5h 42% (resets in 2h)");
        expect(lines[1]).toContain("7d 40% (resets in 4d)");
        expect(lines[1]).toContain("pace +53%");
        expect(lines[2]).toContain("no reading yet");
        expect(lines.join("\n")).not.toContain("me");
    });

    test("a ChatGPT seat at its limit says so", () => {
        const lines = planUsageLines(parsePlanUsage(BODY), "codex", NOW);
        expect(lines[1]).toContain("limit reached");
        expect(lines[1]).toContain("pace n/a (no-weekly-window)");
    });

    test("no answer is said plainly, not guessed", () => {
        expect(planUsageLines(null, "claude", NOW)[1]).toContain("did not answer");
    });
});

describe("readPlanUsage", () => {
    beforeEach(() => resetPlanUsageCache());

    test("reads at most once a minute", async () => {
        const { urls, f } = fakeFetch(200, BODY);
        await readPlanUsage("http://d", { fetch: f, now: NOW });
        await readPlanUsage("http://d", { fetch: f, now: NOW + 30_000 });
        expect(urls).toEqual(["http://d/usage"]);
        await readPlanUsage("http://d", { fetch: f, now: NOW + 61_000 });
        expect(urls).toHaveLength(2);
    });

    test("a forced read does not join an idle read already in flight", async () => {
        const later = { ...BODY, seats: BODY.seats.slice(0, 1) };
        const bodies = [BODY, later];
        const releases: (() => void)[] = [];
        let calls = 0;
        const f = async (): Promise<Response> => {
            const body = bodies[calls++];
            await new Promise<void>((resolve) => releases.push(resolve));
            return new Response(JSON.stringify(body), { status: 200 });
        };
        const release = async (): Promise<void> => {
            while (releases.length === 0) await Bun.sleep(0);
            releases.shift()!();
        };
        const idle = readPlanUsage("http://d", { fetch: f, now: NOW });
        const forced = readPlanUsage("http://d", { fetch: f, now: NOW, force: true });
        await release();
        expect(await idle).toEqual(parsePlanUsage(BODY));
        await release();
        expect(calls).toBe(2);
        expect(await forced).toEqual(parsePlanUsage(later));
    });

    test("a failed read keeps the last good reading", async () => {
        const good = fakeFetch(200, BODY);
        const first = await readPlanUsage("http://d", { fetch: good.f, now: NOW });
        expect(first).not.toBeNull();
        const down = fakeFetch(503, { error: "restarting" });
        const again = await readPlanUsage("http://d", { fetch: down.f, now: NOW, force: true });
        expect(again).toEqual(first);
        const thrown = async (): Promise<Response> => {
            throw new Error("ECONNREFUSED");
        };
        expect(await readPlanUsage("http://d", { fetch: thrown, now: NOW, force: true })).toEqual(
            first,
        );
    });

    test("a proxy too old for the endpoint reads as no answer", async () => {
        const { f } = fakeFetch(404, { error: "not found" });
        expect(await readPlanUsage("http://d", { fetch: f, now: NOW })).toBeNull();
    });
});

describe("fetchChatGptSeats", () => {
    test("reads aliases and models from GET /codex", async () => {
        const { urls, f } = fakeFetch(200, {
            backend: "https://chatgpt.com/backend-api/codex",
            requests: 0,
            accounts: [{ alias: "altman", status: "ok", models: ["gpt-5.5", 7] }],
        });
        expect(await fetchChatGptSeats("http://d", { fetch: f })).toEqual([
            { alias: "altman", status: "ok", models: ["gpt-5.5"] },
        ]);
        expect(urls).toEqual(["http://d/codex"]);
    });

    test("no accounts is an empty list, a refusal is null", async () => {
        expect(
            await fetchChatGptSeats("http://d", { fetch: fakeFetch(200, { accounts: [] }).f }),
        ).toEqual([]);
        expect(await fetchChatGptSeats("http://d", { fetch: fakeFetch(401, {}).f })).toBeNull();
    });
});
