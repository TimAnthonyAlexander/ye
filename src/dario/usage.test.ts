import { beforeEach, describe, expect, test } from "bun:test";
import { fetchChatGptSeats } from "./accounts.ts";
import {
    parsePlanUsage,
    planUsageCompact,
    planUsageLines,
    readPlanUsage,
    resetPlanUsageCache,
} from "./usage.ts";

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

describe("planUsageCompact", () => {
    test("the lead seat in a few characters", () => {
        expect(planUsageCompact(parsePlanUsage(BODY), "claude")).toBe("5h 42% 7d 40% pace +53%");
        expect(planUsageCompact(parsePlanUsage(BODY), "codex")).toBe("5h 3% limit");
        expect(planUsageCompact(null, "claude")).toBeNull();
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
