import { describe, expect, test } from "bun:test";
import { chatGptTitleModel } from "../../storage/title.ts";
import { discoveredDarioModels, fetchDarioModels, refreshDarioModels } from "./discovery.ts";

// What dario's GET /v1/models returns: Claude's catalogue with `[1m]` twins,
// user aliases, and the ChatGPT seat's slugs owned by `openai`.
const BODY = {
    object: "list",
    data: [
        { id: "claude-opus-5-5", object: "model", owned_by: "anthropic" },
        { id: "claude-opus-5-5[1m]", object: "model", owned_by: "anthropic" },
        { id: "claude-haiku-5-5", object: "model", owned_by: "anthropic" },
        { id: "opus", object: "model", owned_by: "anthropic" },
        { id: "gpt-5.6-sol", object: "model", owned_by: "openai" },
        { id: "gpt-6-luna", object: "model", owned_by: "openai" },
    ],
};

const fake = (status: number) => {
    const urls: string[] = [];
    const f = async (url: string): Promise<Response> => {
        urls.push(url);
        return new Response(JSON.stringify(BODY), { status });
    };
    return { urls, f };
};

describe("fetchDarioModels", () => {
    test("the Claude side takes real Claude ids, [1m] twins included, and no aliases", async () => {
        const { urls, f } = fake(200);
        expect(await fetchDarioModels("http://localhost:3456/", "claude", { fetch: f })).toEqual([
            "claude-opus-5-5",
            "claude-opus-5-5[1m]",
            "claude-haiku-5-5",
        ]);
        expect(urls).toEqual(["http://localhost:3456/v1/models"]);
    });

    test("the ChatGPT side takes what the seat lists", async () => {
        expect(await fetchDarioModels("http://d", "chatgpt", { fetch: fake(200).f })).toEqual([
            "gpt-5.6-sol",
            "gpt-6-luna",
        ]);
    });

    test("a non-2xx throws so /model can say it fell back", async () => {
        await expect(
            fetchDarioModels("http://d", "claude", { fetch: fake(503).f }),
        ).rejects.toThrow(/HTTP 503/);
    });

    test("refresh remembers the list and never throws", async () => {
        expect(
            await refreshDarioModels("http://d", "chatgpt", { fetch: fake(200).f }),
        ).toHaveLength(2);
        expect(discoveredDarioModels("chatgpt")).toContain("gpt-6-luna");
        expect(await refreshDarioModels("http://d", "chatgpt", { fetch: fake(500).f })).toBeNull();
        expect(discoveredDarioModels("chatgpt")).toContain("gpt-6-luna");
    });
});

describe("chatGptTitleModel", () => {
    test("prefers the smallest tier the seat lists, else no title", () => {
        expect(chatGptTitleModel(["gpt-5.6-sol", "gpt-6-luna", "gpt-5.6-luna"])).toBe("gpt-6-luna");
        expect(chatGptTitleModel(["gpt-5.6-sol", "gpt-5.6-luna"])).toBe("gpt-5.6-luna");
        expect(chatGptTitleModel(["gpt-5.5"])).toBeNull();
        expect(chatGptTitleModel([])).toBeNull();
    });
});
