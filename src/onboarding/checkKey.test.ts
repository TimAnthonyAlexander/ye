import { describe, expect, test } from "bun:test";
import { checkApiKey } from "./checkKey.ts";

const recorder = (status: number | Error) => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
        calls.push({ url, headers: init?.headers as Record<string, string> });
        if (status instanceof Error) throw status;
        return new Response("{}", { status });
    };
    return { calls, fetchImpl };
};

describe("checkApiKey", () => {
    test("asks each API one cheap authenticated read", async () => {
        const cases = [
            ["openrouter", "https://openrouter.ai/api/v1", "https://openrouter.ai/api/v1/key"],
            ["anthropic", "https://api.anthropic.com", "https://api.anthropic.com/v1/models"],
            ["openai", "https://api.openai.com/v1/", "https://api.openai.com/v1/models"],
            ["deepseek", "https://api.deepseek.com", "https://api.deepseek.com/models"],
        ] as const;
        for (const [id, base, url] of cases) {
            const r = recorder(200);
            expect(await checkApiKey(id, base, "k", r.fetchImpl)).toEqual({ ok: true });
            expect(r.calls[0]?.url).toBe(url);
        }
    });

    test("Anthropic gets its own key header, the others a bearer", async () => {
        const anthropic = recorder(200);
        await checkApiKey("anthropic", "https://api.anthropic.com", "sk-ant", anthropic.fetchImpl);
        expect(anthropic.calls[0]?.headers["x-api-key"]).toBe("sk-ant");
        const openai = recorder(200);
        await checkApiKey("openai", "https://api.openai.com/v1", "sk", openai.fetchImpl);
        expect(openai.calls[0]?.headers["Authorization"]).toBe("Bearer sk");
    });

    test("a refused key, another status and no answer read differently", async () => {
        const refused = await checkApiKey(
            "openai",
            "https://api.openai.com/v1",
            "k",
            recorder(401).fetchImpl,
        );
        expect(refused).toEqual({
            ok: false,
            message: "api.openai.com refused this key. Check it and paste it again.",
        });
        const down = await checkApiKey(
            "openai",
            "https://api.openai.com/v1",
            "k",
            recorder(503).fetchImpl,
        );
        expect(down.ok === false && down.message).toContain("HTTP 503");
        const offline = await checkApiKey(
            "openai",
            "https://api.openai.com/v1",
            "k",
            recorder(new Error("ENOTFOUND")).fetchImpl,
        );
        expect(offline.ok === false && offline.message).toBe(
            "Could not reach api.openai.com: ENOTFOUND",
        );
    });
});
