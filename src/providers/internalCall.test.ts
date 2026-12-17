import { describe, expect, test } from "bun:test";
import type { Config } from "../config/index.ts";
import { type InternalCallKind, resolveInternalCall } from "./internalCall.ts";
import type { Provider, ProviderEvent, ProviderInput } from "./types.ts";

const makeActive = (id = "openrouter"): Provider => ({
    id,
    capabilities: { promptCache: false, toolUse: true, vision: false, serverSideWebSearch: false },
    // eslint-disable-next-line require-yield
    async *stream(_input: ProviderInput): AsyncIterable<ProviderEvent> {
        throw new Error("not called");
    },
    async getContextSize() {
        return 100_000;
    },
});

const makeConfig = (extra: Record<string, unknown> = {}): Config =>
    ({
        defaultProvider: "openrouter",
        providers: {},
        defaultModel: { provider: "openrouter", model: "expensive/model" },
        ...extra,
    }) as unknown as Config;

const activeOptions = { providerSort: "price" };

const resolve = (kind: InternalCallKind, config = makeConfig(), providerId = "openrouter") =>
    resolveInternalCall({
        config,
        kind,
        activeProvider: makeActive(providerId),
        activeModel: "expensive/model",
        activeProviderOptions: activeOptions,
    });

describe("resolveInternalCall", () => {
    test("compaction summaries stay on the active model and its options", () => {
        const target = resolve("summarize");
        expect(target.model).toBe("expensive/model");
        expect(target.providerOptions).toEqual(activeOptions);
    });

    test("the other kinds run on the provider's small model with reasoning off", () => {
        for (const kind of ["memory", "webFetch", "goal"] as const) {
            const target = resolve(kind);
            expect(target.model).toBe("deepseek/deepseek-v4-flash");
            expect(target.provider.id).toBe("openrouter");
            expect(target.providerOptions).toEqual({ reasoning: false });
        }
        expect(resolve("goal", makeConfig(), "anthropic").model).toBe("claude-haiku-5-5");
    });

    test("a provider with no small model keeps the active model", () => {
        const target = resolve("goal", makeConfig(), "dario-openai");
        expect(target.model).toBe("expensive/model");
        expect(target.providerOptions).toEqual(activeOptions);
    });

    test("webTools.summarizeModel wins for WebFetch only", () => {
        const config = makeConfig({ webTools: { summarizeModel: "explicit/model" } });
        expect(resolve("webFetch", config).model).toBe("explicit/model");
        expect(resolve("memory", config).model).toBe("deepseek/deepseek-v4-flash");
    });
});
