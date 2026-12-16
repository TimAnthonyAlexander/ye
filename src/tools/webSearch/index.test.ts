import { describe, expect, test } from "bun:test";
import type { Config } from "../../config/index.ts";
import type { Provider, ProviderEvent, ProviderInput } from "../../providers/index.ts";
import type { RenderOptions, RenderResult } from "../../browser/index.ts";
import type { ToolContext } from "../types.ts";
import type { ParseOutcome } from "./duckduckgo.ts";
import { makeWebSearchTool, WebSearchTool, type FallbackDeps } from "./index.ts";

const makeProvider = (
    id: string,
    events: readonly ProviderEvent[],
    serverSide: boolean,
): { provider: Provider; calls: ProviderInput[] } => {
    const calls: ProviderInput[] = [];
    const provider: Provider = {
        id,
        capabilities: {
            promptCache: false,
            toolUse: true,
            vision: false,
            serverSideWebSearch: serverSide,
        },
        async *stream(input: ProviderInput): AsyncIterable<ProviderEvent> {
            calls.push(input);
            for (const e of events) yield e;
        },
        async getContextSize() {
            return 100_000;
        },
    };
    return { provider, calls };
};

const BRAVE_PAGE =
    '<div data-type="web"><a href="https://bun.sh/">x</a>' +
    '<div class="search-snippet-title" title="Bun">Bun</div></div>';
const DDG_PAGE = '<a class="result__a" href="https://duck.example/">Duck</a>';

interface FakeOptions {
    readonly browser?: boolean;
    readonly render?: (url: string, opts: RenderOptions) => RenderResult;
    readonly fetchBrave?: ParseOutcome;
    readonly fetchDuckDuckGo?: ParseOutcome;
}

const fakeDeps = (o: FakeOptions): { deps: FallbackDeps; log: string[] } => {
    const log: string[] = [];
    const failed: ParseOutcome = { ok: false, error: "offline" };
    const deps: FallbackDeps = {
        resolveBrowser: () =>
            o.browser === false
                ? { ok: false, reason: "none" }
                : { ok: true, path: "/fake/chrome", kind: "chrome", source: "detected" },
        render: async (_target, url, opts) => {
            log.push(`render ${new URL(url).hostname}`);
            return o.render?.(url, opts) ?? { ok: false, error: "no browser" };
        },
        fetchBrave: async () => {
            log.push("fetch brave");
            return o.fetchBrave ?? failed;
        },
        fetchDuckDuckGo: async () => {
            log.push("fetch duckduckgo");
            return o.fetchDuckDuckGo ?? failed;
        },
    };
    return { deps, log };
};

const baseConfig: Config = {
    defaultProvider: "openrouter",
    providers: { openrouter: { baseUrl: "https://example.test", apiKeyEnv: "OR_KEY" } },
    defaultModel: { provider: "openrouter", model: "x-ai/grok-foo" },
};

const makeCtx = (provider: Provider, cfg: Config = baseConfig): ToolContext => ({
    cwd: "/tmp",
    signal: new AbortController().signal,
    sessionId: "s",
    projectId: "p",
    turnIndex: 0,
    turnState: { readFiles: new Map(), todos: [] },
    provider,
    config: cfg,
    activeModel: "x-ai/grok-foo",
    headless: false,
    log: () => {},
});

describe("WebSearchTool dispatch — openrouter", () => {
    test("openrouter provider with citations returns canonical URLs (not text)", async () => {
        const { provider, calls } = makeProvider(
            "openrouter",
            [
                {
                    type: "text.delta",
                    text: "- [Bad](https://vertexaisearch.cloud.google.com/grounding-api-redirect/XYZ)",
                },
                {
                    type: "citations",
                    citations: [{ url: "https://bun.sh", title: "Bun" }],
                },
                { type: "stop", reason: "end_turn" },
            ],
            true,
        );
        const r = await WebSearchTool.execute({ query: "bun runtime" }, makeCtx(provider));
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.value).toBe("- [Bun](https://bun.sh)");
            expect(r.value).not.toContain("vertexaisearch");
        }
        expect(calls).toHaveLength(1);
    });

    test("engine=fallback skips OR entirely (no provider.stream call)", async () => {
        const { provider, calls } = makeProvider("openrouter", [], true);
        const { deps } = fakeDeps({ browser: false });
        await makeWebSearchTool(deps).execute(
            { query: "anything", engine: "fallback" },
            makeCtx(provider),
        );
        expect(calls).toHaveLength(0);
    });

    test("openrouter error → searchFallback off → returns error mentioning the OR failure", async () => {
        const { provider } = makeProvider(
            "openrouter",
            [
                {
                    type: "stop",
                    reason: "error",
                    error: { kind: "server", message: "OR is down", retryable: false },
                },
            ],
            true,
        );
        const cfg: Config = { ...baseConfig, webTools: { searchFallback: "off" } };
        const r = await WebSearchTool.execute({ query: "bun runtime" }, makeCtx(provider, cfg));
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.error).toMatch(/OR is down/);
            expect(r.error).toMatch(/searchFallback/);
        }
    });

    test("non-server provider, searchFallback off → returns error", async () => {
        const { provider } = makeProvider("ollama", [], false);
        const cfg: Config = { ...baseConfig, webTools: { searchFallback: "off" } };
        const r = await WebSearchTool.execute({ query: "bun runtime" }, makeCtx(provider, cfg));
        expect(r.ok).toBe(false);
    });

    test("short query rejected", async () => {
        const { provider } = makeProvider("openrouter", [], true);
        const r = await WebSearchTool.execute({ query: "x" }, makeCtx(provider));
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toMatch(/at least 2/);
    });
});

describe("WebSearchTool fallback chain", () => {
    const ollama = (): Provider => makeProvider("ollama", [], false).provider;
    const progressCtx = (lines: string[]): ToolContext => ({
        ...makeCtx(ollama()),
        emitProgress: (l) => lines.push(...l),
    });

    test("browser DuckDuckGo answers first and the result names its engine", async () => {
        const { deps, log } = fakeDeps({
            render: () => ({ ok: true, status: 200, html: DDG_PAGE }),
        });
        const r = await makeWebSearchTool(deps).execute({ query: "bun" }, makeCtx(ollama()));
        expect(r).toEqual({
            ok: true,
            value: "results from duckduckgo (browser)\n- [Duck](https://duck.example/)",
        });
        expect(log).toEqual(["render html.duckduckgo.com"]);
    });

    test("browser Brave still answers when DuckDuckGo fails", async () => {
        const { deps, log } = fakeDeps({
            render: (url) =>
                url.includes("brave")
                    ? { ok: true, status: 200, html: BRAVE_PAGE }
                    : { ok: false, error: "boom" },
        });
        const r = await makeWebSearchTool(deps).execute({ query: "bun" }, makeCtx(ollama()));
        expect(r).toEqual({
            ok: true,
            value: "results from brave (browser)\n- [Bun](https://bun.sh/)",
        });
        expect(log).toEqual(["render html.duckduckgo.com", "render search.brave.com"]);
    });

    test("order: browser DuckDuckGo, browser Brave, fetch DuckDuckGo, fetch Brave", async () => {
        const { deps, log } = fakeDeps({
            render: () => ({ ok: false, error: "boom" }),
            fetchBrave: { ok: true, results: [{ title: "B", url: "https://b.example/" }] },
        });
        const lines: string[] = [];
        const r = await makeWebSearchTool(deps).execute({ query: "bun" }, progressCtx(lines));
        expect(log).toEqual([
            "render html.duckduckgo.com",
            "render search.brave.com",
            "fetch duckduckgo",
            "fetch brave",
        ]);
        expect(r).toEqual({
            ok: true,
            value: "results from brave\n- [B](https://b.example/)",
        });
        expect(lines).toContain(
            "duckduckgo (browser) failed (duckduckgo: boom); falling back to brave (browser)",
        );
    });

    test("a challenged browser DuckDuckGo falls through to browser Brave", async () => {
        const { deps, log } = fakeDeps({
            render: (url) =>
                url.includes("duckduckgo")
                    ? { ok: true, status: 429, html: "<html></html>" }
                    : { ok: true, status: 200, html: BRAVE_PAGE },
        });
        const r = await makeWebSearchTool(deps).execute({ query: "bun" }, makeCtx(ollama()));
        expect(r).toEqual({
            ok: true,
            value: "results from brave (browser)\n- [Bun](https://bun.sh/)",
        });
        expect(log).toEqual(["render html.duckduckgo.com", "render search.brave.com"]);
    });

    test("no browser: exactly the fetch chain, nothing rendered", async () => {
        const { deps, log } = fakeDeps({
            browser: false,
            fetchBrave: { ok: true, results: [{ title: "B", url: "https://b.example/" }] },
        });
        const r = await makeWebSearchTool(deps).execute({ query: "bun" }, makeCtx(ollama()));
        expect(r).toEqual({ ok: true, value: "results from brave\n- [B](https://b.example/)" });
        expect(log).toEqual(["fetch duckduckgo", "fetch brave"]);
    });

    test("every engine failing names each one", async () => {
        const { deps } = fakeDeps({ render: () => ({ ok: false, error: "launch failed" }) });
        const r = await makeWebSearchTool(deps).execute({ query: "bun" }, makeCtx(ollama()));
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.error).toContain("brave (browser): brave: launch failed");
            expect(r.error).toContain("duckduckgo (browser): duckduckgo: launch failed");
            expect(r.error).toContain("brave: offline");
            expect(r.error).toContain("duckduckgo: offline");
        }
    });

    test("an abort during the browser step stops the chain", async () => {
        const ac = new AbortController();
        const { deps, log } = fakeDeps({
            render: () => {
                ac.abort();
                return { ok: false, error: "aborted" };
            },
        });
        const r = await makeWebSearchTool(deps).execute(
            { query: "bun" },
            { ...makeCtx(ollama()), signal: ac.signal },
        );
        expect(r).toEqual({ ok: false, error: "WebSearch aborted" });
        expect(log).toEqual(["render html.duckduckgo.com"]);
    });

    test("the byte cap and signal reach the browser", async () => {
        let seen: RenderOptions | undefined;
        const { deps } = fakeDeps({
            render: (_url, opts) => {
                seen = opts;
                return { ok: true, status: 200, html: BRAVE_PAGE };
            },
        });
        const cfg: Config = { ...baseConfig, webTools: { maxFetchBytes: 1234 } };
        const ctx = makeCtx(ollama(), cfg);
        await makeWebSearchTool(deps).execute({ query: "bun" }, ctx);
        expect(seen?.maxBytes).toBe(1234);
        expect(seen?.signal).toBe(ctx.signal);
    });
});
