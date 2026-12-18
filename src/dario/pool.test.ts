import { describe, expect, test } from "bun:test";
import { parseClaudeAccounts, testClaude, TEST_MODEL } from "./pool.ts";

describe("parseClaudeAccounts", () => {
    test("reads what GET /accounts sends", () => {
        const body = {
            mode: "pool",
            accounts: [
                {
                    alias: "taa",
                    util5h: 0.88,
                    util7d: 0.78,
                    status: "allowed_warning",
                    action: "none",
                    requestCount: 2978,
                    rejectedCount: 2,
                    accountEmail: "ti***@gmail.com",
                    daysToWall: 25,
                },
                { alias: "bare" },
                { util5h: 0.1 },
            ],
        };
        expect(parseClaudeAccounts(body)).toEqual([
            {
                alias: "taa",
                email: "ti***@gmail.com",
                status: "allowed_warning",
                action: "none",
                used5h: 0.88,
                used7d: 0.78,
                served: 2978,
                limited: 2,
                daysToSignIn: 25,
            },
            {
                alias: "bare",
                email: null,
                status: "unknown",
                action: "none",
                used5h: null,
                used7d: null,
                served: 0,
                limited: 0,
                daysToSignIn: null,
            },
        ]);
    });

    test("anything but an accounts list is null", () => {
        expect(parseClaudeAccounts({ mode: "single" })).toBeNull();
        expect(parseClaudeAccounts(null)).toBeNull();
    });
});

describe("testClaude", () => {
    test("one small Haiku request through the proxy, timed", async () => {
        let sent: { url: string; init?: RequestInit } | null = null;
        let t = 0;
        const result = await testClaude("http://localhost:3456", {
            fetch: async (url, init) => {
                sent = { url, ...(init ? { init } : {}) };
                t = 812;
                return new Response("{}", { status: 200 });
            },
            now: () => t,
        });
        expect(result).toEqual({ ok: true, ms: 812 });
        expect(sent!.url).toBe("http://localhost:3456/v1/messages");
        expect(JSON.parse(sent!.init?.body as string).model).toBe(TEST_MODEL);
        expect((sent!.init?.headers as Record<string, string>)["x-api-key"]).toBe("dario");
    });

    test("a refusal carries dario's message", async () => {
        const result = await testClaude("http://localhost:3456", {
            fetch: async () =>
                new Response(JSON.stringify({ error: { message: "all accounts exhausted" } }), {
                    status: 429,
                }),
        });
        expect(result).toEqual({ ok: false, message: "HTTP 429: all accounts exhausted" });
    });
});
