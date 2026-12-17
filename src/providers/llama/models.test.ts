import { describe, expect, test } from "bun:test";
import {
    findLlamaModel,
    llamaModelLabel,
    normalizeLlamaUrl,
    parseLlamaModels,
    sendsKeyInClear,
} from "./models.ts";

describe("normalizeLlamaUrl", () => {
    test("the server root, whatever suffix was typed", () => {
        expect(normalizeLlamaUrl("http://h:8090")).toBe("http://h:8090");
        expect(normalizeLlamaUrl("http://h:8090/")).toBe("http://h:8090");
        expect(normalizeLlamaUrl(" http://h:8090/v1/ ")).toBe("http://h:8090");
        expect(normalizeLlamaUrl("https://llm.example.com/proxy/v1")).toBe(
            "https://llm.example.com/proxy",
        );
    });
});

describe("parseLlamaModels", () => {
    test("reads id, aliases and n_ctx; skips entries without an id", () => {
        const models = parseLlamaModels({
            data: [
                {
                    id: "/opt/llm/models/Qwen_Qwen3.6-35B-A3B-Q4_K_M.gguf",
                    aliases: ["qwen", 7],
                    meta: { n_ctx: 16384 },
                },
                { id: "plain" },
                { aliases: ["orphan"] },
            ],
        });
        expect(models).toEqual([
            {
                id: "/opt/llm/models/Qwen_Qwen3.6-35B-A3B-Q4_K_M.gguf",
                aliases: ["qwen"],
                label: "Qwen_Qwen3.6-35B-A3B-Q4_K_M",
                contextSize: 16384,
            },
            { id: "plain", aliases: [], label: "plain" },
        ]);
    });

    test("anything else is no models", () => {
        expect(parseLlamaModels(null)).toEqual([]);
        expect(parseLlamaModels({ models: [] })).toEqual([]);
    });
});

describe("findLlamaModel", () => {
    const one = parseLlamaModels({ data: [{ id: "/m/a.gguf", aliases: ["a"] }] });
    const two = parseLlamaModels({ data: [{ id: "a" }, { id: "b" }] });

    test("by id or alias", () => {
        expect(findLlamaModel(one, "a")?.id).toBe("/m/a.gguf");
        expect(findLlamaModel(two, "b")?.id).toBe("b");
    });

    test("a server with one model answers any id with it; with two it does not", () => {
        expect(findLlamaModel(one, "llama-server")?.id).toBe("/m/a.gguf");
        expect(findLlamaModel(two, "llama-server")).toBeUndefined();
    });
});

describe("llamaModelLabel", () => {
    test("the file name without .gguf", () => {
        expect(llamaModelLabel("/opt/llm/models/Qwen3-8B-Q4_K_M.gguf")).toBe("Qwen3-8B-Q4_K_M");
        expect(llamaModelLabel("C:\\models\\phi.GGUF")).toBe("phi");
        expect(llamaModelLabel("my-alias")).toBe("my-alias");
    });
});

describe("sendsKeyInClear", () => {
    test("plain http to another machine", () => {
        expect(sendsKeyInClear("http://176.9.104.251:8090")).toBe(true);
        expect(sendsKeyInClear("http://llm.internal")).toBe(true);
    });

    test("https, or this machine, is fine", () => {
        expect(sendsKeyInClear("https://176.9.104.251:8090")).toBe(false);
        expect(sendsKeyInClear("http://localhost:8080")).toBe(false);
        expect(sendsKeyInClear("http://127.0.0.1:8080")).toBe(false);
        expect(sendsKeyInClear("http://[::1]:8080")).toBe(false);
    });
});
