import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PickerPayload } from "../commands/types.ts";
import { DEFAULT_CONFIG, type Config } from "../config/index.ts";
import type { LlamaProbe } from "../providers/llama/models.ts";
import { needsWelcome, runWelcome, type WelcomeDeps, type WelcomeSurface } from "./welcome.ts";

const ENV_KEYS = ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "DEEPSEEK_API_KEY"];
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
    for (const k of ENV_KEYS) {
        saved[k] = process.env[k];
        delete process.env[k];
    }
});
afterEach(() => {
    for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
    }
});

// Scripted answers: each pick, secret and text prompt takes the next one in
// its queue; null is Esc.
const script = (answers: {
    picks?: (string | null)[];
    secrets?: (string | null)[];
    texts?: (string | null)[];
}) => {
    const picks = [...(answers.picks ?? [])];
    const secrets = [...(answers.secrets ?? [])];
    const texts = [...(answers.texts ?? [])];
    const asked: PickerPayload[] = [];
    const lines: { text: string; tone: string }[] = [];
    const steps: string[] = [];
    const surface: WelcomeSurface = {
        pick: async (payload) => {
            asked.push(payload);
            return picks.shift() ?? null;
        },
        pickDetailed: async () => null,
        askSecret: async () => secrets.shift() ?? null,
        askText: async () => texts.shift() ?? null,
        steps: (labels, current) => steps.push(labels[current]!),
        say: (text, tone = "plain") => lines.push({ text, tone }),
        clearLines: () => {},
        streamOutput: () => ({ write: () => {}, close: () => {} }),
        suspendTty: (fn) => fn(),
    };
    return { surface, asked, lines, steps };
};

const cfg: Config = DEFAULT_CONFIG;

const keyChecks = (...results: boolean[]): WelcomeDeps["checkKey"] => {
    const queue = [...results];
    return async () =>
        queue.shift() === true ? { ok: true } : { ok: false, message: "refused this key" };
};

describe("needsWelcome", () => {
    test("a default provider without a key needs it, one with a key does not", () => {
        expect(needsWelcome(cfg)).toBe(true);
        process.env["OPENROUTER_API_KEY"] = "sk-or";
        expect(needsWelcome(cfg)).toBe(false);
    });

    test("keyless providers never need it", () => {
        expect(needsWelcome({ ...cfg, defaultProvider: "ollama" })).toBe(false);
    });
});

describe("runWelcome", () => {
    test("lists every provider, grouped", async () => {
        const s = script({ picks: [null] });
        await runWelcome(s.surface, cfg);
        const options = s.asked[0]!.options;
        expect(options.filter((o) => o.kind === "header").map((o) => o.label)).toEqual([
            "Subscription",
            "API key",
            "On your machine",
        ]);
        expect(options.filter((o) => o.kind !== "header").map((o) => o.id)).toEqual([
            "dario",
            "dario-openai",
            "anthropic",
            "openai",
            "openrouter",
            "deepseek",
            "ollama",
            "llama",
        ]);
    });

    test("Esc on the provider list gives up", async () => {
        const s = script({ picks: [null] });
        expect(await runWelcome(s.surface, cfg)).toBeNull();
    });

    test("an API provider: model, then a key that is checked and saved", async () => {
        const s = script({ picks: ["anthropic", "claude-sonnet-5-5"], secrets: [" sk-ant "] });
        const chosen = await runWelcome(s.surface, cfg, { checkKey: keyChecks(true) });
        expect(chosen).toEqual({
            providerId: "anthropic",
            model: "claude-sonnet-5-5",
            edits: [
                { path: "defaultProvider", value: "anthropic" },
                { path: "defaultModel.provider", value: "anthropic" },
                { path: "defaultModel.model", value: "claude-sonnet-5-5" },
                { path: "providers.anthropic.baseUrl", value: "https://api.anthropic.com" },
                { path: "providers.anthropic.apiKeyEnv", value: "ANTHROPIC_API_KEY" },
                { path: "providers.anthropic.apiKey", value: "sk-ant" },
            ],
        });
        expect(s.steps).toEqual(["Provider", "Model", "API key"]);
        expect(s.asked[1]?.initialId).toBe("claude-opus-5-5");
    });

    test("a refused key says so and asks again", async () => {
        const s = script({ picks: ["openai", "gpt-6.2-sol"], secrets: ["bad", "good"] });
        const chosen = await runWelcome(s.surface, cfg, { checkKey: keyChecks(false, true) });
        expect(chosen?.edits).toContainEqual({ path: "providers.openai.apiKey", value: "good" });
        expect(s.lines).toContainEqual({ text: "refused this key", tone: "error" });
    });

    test("a key already in the environment is checked and not asked for", async () => {
        process.env["DEEPSEEK_API_KEY"] = "sk-env";
        const s = script({ picks: ["deepseek", "deepseek-flash"] });
        const chosen = await runWelcome(s.surface, cfg, { checkKey: keyChecks(true) });
        expect(chosen?.edits.some((e) => e.path === "providers.deepseek.apiKey")).toBe(false);
    });

    test("Esc goes back one step at a time", async () => {
        const s = script({
            picks: [
                "openrouter",
                "~google/gemini-flash-latest",
                null,
                "deepseek",
                "deepseek-flash",
            ],
            secrets: [null, "sk"],
        });
        const chosen = await runWelcome(s.surface, cfg, { checkKey: keyChecks(true) });
        expect(chosen?.providerId).toBe("deepseek");
        expect(s.asked.map((a) => a.title)).toEqual([
            "Where should Ye's model run?",
            "Which OpenRouter model?",
            "Which OpenRouter model?",
            "Where should Ye's model run?",
            "Which DeepSeek API model?",
        ]);
    });

    test("a subscription runs dario, then lists what the proxy serves", async () => {
        const plans: string[] = [];
        const s = script({ picks: ["dario-openai", "gpt-5.6-terra"] });
        const chosen = await runWelcome(s.surface, cfg, {
            ensureDario: async (_surface, _url, plan) => {
                plans.push(plan);
                return { ok: true, note: "ChatGPT seat ready" };
            },
            darioModels: async () => ["gpt-5.6-terra", "gpt-5.6-sol", "gpt-5.6-luna"],
        });
        expect(plans).toEqual(["chatgpt"]);
        expect(chosen?.model).toBe("gpt-5.6-terra");
        expect(s.asked[1]?.initialId).toBe("gpt-5.6-sol");
        expect(s.asked[1]?.options.map((o) => o.id)).toContain("gpt-5.6-luna");
        expect(s.steps).toEqual(["Provider", "Sign in", "Model"]);
    });

    test("a dario setup that does not finish goes back to the providers", async () => {
        const s = script({ picks: ["dario", null] });
        const chosen = await runWelcome(s.surface, cfg, {
            ensureDario: async () => ({ ok: false, error: "dario is not installed" }),
        });
        expect(chosen).toBeNull();
        expect(s.lines).toContainEqual({ text: "dario is not installed", tone: "error" });
    });

    test("Ollama: the address is checked, then its models are listed", async () => {
        const addresses: string[] = [];
        const s = script({
            picks: ["ollama", "qwen3.8:27b"],
            texts: ["localhost:11434", "localhost:11500"],
        });
        const chosen = await runWelcome(s.surface, cfg, {
            ollamaTags: async (url) => {
                addresses.push(url);
                if (url.endsWith(":11434")) throw new Error("connection refused");
                return [{ id: "qwen3.8:27b", label: "qwen3.8:27b (17.0G)", sizeBytes: 17e9 }];
            },
        });
        expect(addresses).toEqual(["http://localhost:11434", "http://localhost:11500"]);
        expect(
            s.lines.some((l) => l.tone === "error" && l.text.includes("connection refused")),
        ).toBe(true);
        expect(chosen?.edits).toContainEqual({
            path: "providers.ollama.baseUrl",
            value: "http://localhost:11500",
        });
    });

    test("llama-server asking for a key gets one, and it is saved", async () => {
        const probes: (string | undefined)[] = [];
        const s = script({
            picks: ["llama", "qwen"],
            texts: ["http://gpu-box:8080"],
            secrets: ["server-key"],
        });
        const chosen = await runWelcome(s.surface, cfg, {
            probeLlama: async (_url, key): Promise<LlamaProbe> => {
                probes.push(key);
                return key === undefined
                    ? {
                          ok: false,
                          reason: "auth",
                          message: "http://gpu-box:8080 needs a key (HTTP 401)",
                      }
                    : { ok: true, models: [{ id: "qwen", aliases: [], label: "Qwen" }] };
            },
        });
        expect(probes).toEqual([undefined, "server-key"]);
        expect(chosen?.edits).toContainEqual({
            path: "providers.llama.apiKey",
            value: "server-key",
        });
        expect(chosen?.edits).toContainEqual({
            path: "providers.llama.baseUrl",
            value: "http://gpu-box:8080",
        });
    });
});
