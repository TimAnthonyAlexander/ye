import { describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG } from "../config/defaults.ts";
import type { Config } from "../config/index.ts";
import type { ConfigEdit } from "../config/edit.ts";
import { describeProbe, llamaSettings, parseLlamaUrl, runLlamaSubcommand } from "./llama.ts";
import type { SlashCommandContext } from "./types.ts";

describe("parseLlamaUrl", () => {
    test("adds http:// to a bare host and drops /v1", () => {
        expect(parseLlamaUrl("176.9.104.251:8090")).toBe("http://176.9.104.251:8090");
        expect(parseLlamaUrl("https://llm.example.com/v1/")).toBe("https://llm.example.com");
        expect(parseLlamaUrl(" http://localhost:8080 ")).toBe("http://localhost:8080");
    });

    test("refuses what is not an http(s) URL", () => {
        expect(parseLlamaUrl("ftp://host")).toBeNull();
        expect(parseLlamaUrl("http://")).toBeNull();
    });
});

describe("llamaSettings", () => {
    const withLlama = (apiKey?: string): Config => ({
        ...DEFAULT_CONFIG,
        providers: {
            ...DEFAULT_CONFIG.providers,
            llama: {
                baseUrl: "http://h:8090/v1",
                apiKeyEnv: "YE_TEST_LLAMA_KEY_UNSET",
                ...(apiKey !== undefined ? { apiKey } : {}),
            },
        },
    });

    test("where the key comes from, never the key itself", () => {
        expect(llamaSettings(withLlama()).keySource).toBe("none");
        expect(llamaSettings(withLlama("k")).keySource).toBe("config");
        expect(llamaSettings(withLlama("k")).baseUrl).toBe("http://h:8090");
    });
});

describe("describeProbe", () => {
    test("a refused key points at /provider llama key", () => {
        expect(
            describeProbe(
                { ok: false, reason: "auth", message: "x needs a key (HTTP 401)" },
                "none",
            ),
        ).toContain("/provider llama key");
    });

    test("names the model and its context", () => {
        expect(
            describeProbe(
                { ok: true, models: [{ id: "m", aliases: [], label: "Qwen", contextSize: 16384 }] },
                "config",
            ),
        ).toBe("serves Qwen, 16k context");
    });
});

describe("/provider llama subcommands", () => {
    const ctx = (): {
        readonly ctx: SlashCommandContext;
        readonly edits: ConfigEdit[][];
        readonly messages: string[];
    } => {
        const edits: ConfigEdit[][] = [];
        const messages: string[] = [];
        const c = {
            // A port nothing listens on: the commands probe the server, and
            // localhost:8080 may be some other local app that never answers.
            config: {
                ...DEFAULT_CONFIG,
                providers: {
                    ...DEFAULT_CONFIG.providers,
                    llama: { baseUrl: "http://127.0.0.1:1", apiKeyEnv: "LLAMA_API_KEY" },
                },
            },
            providerId: "openrouter",
            model: "m",
            saveConfigEdits: async (e: readonly ConfigEdit[]) => {
                edits.push([...e]);
            },
            addSystemMessage: (t: string) => messages.push(t),
            askSecret: async () => "typed-key",
        } as unknown as SlashCommandContext;
        return { ctx: c, edits, messages };
    };

    test("a key typed on the command line is refused, so it stays out of history", async () => {
        const { ctx: c, edits } = ctx();
        const result = await runLlamaSubcommand("key abc123", c);
        expect(result.kind).toBe("error");
        expect(edits).toHaveLength(0);
    });

    test("url saves the whole provider block", async () => {
        const { ctx: c, edits } = ctx();
        await runLlamaSubcommand("url http://127.0.0.1:1/v1", c);
        expect(edits[0]).toEqual([
            { path: "providers.llama.baseUrl", value: "http://127.0.0.1:1" },
            { path: "providers.llama.apiKeyEnv", value: "LLAMA_API_KEY" },
        ]);
    });

    test("key saves what the masked prompt returned", async () => {
        const { ctx: c, edits } = ctx();
        await runLlamaSubcommand("key", c);
        expect(edits[0]).toContainEqual({ path: "providers.llama.apiKey", value: "typed-key" });
    });

    test("key clear removes the saved key", async () => {
        const { ctx: c, edits } = ctx();
        await runLlamaSubcommand("key clear", c);
        expect(edits[0]).toContainEqual({ path: "providers.llama.apiKey", value: undefined });
    });

    test("switching to a server that does not answer is refused with the fix", async () => {
        const { ctx: c } = ctx();
        const result = await runLlamaSubcommand("", {
            ...c,
            config: {
                ...DEFAULT_CONFIG,
                providers: {
                    ...DEFAULT_CONFIG.providers,
                    llama: { baseUrl: "http://127.0.0.1:1", apiKeyEnv: "YE_TEST_LLAMA_KEY_UNSET" },
                },
            },
        } as SlashCommandContext);
        expect(result.kind).toBe("error");
        expect(result.kind === "error" && result.message).toContain("/provider llama url");
    });
});
