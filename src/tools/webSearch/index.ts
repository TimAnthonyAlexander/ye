import {
    renderPage,
    resolveBrowser,
    systemDiscoveryDeps,
    type BrowserResolution,
    type RenderPage,
} from "../../browser/index.ts";
import type { WebToolsConfig } from "../../config/index.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";
import { runAnthropicSearch } from "./anthropic.ts";
import { runBraveSearch, type BraveSearchArgs } from "./brave.ts";
import { runBrowserSearch } from "./browser.ts";
import { runDuckDuckGoSearch, type DdgSearchArgs, type ParseOutcome } from "./duckduckgo.ts";
import { runOpenRouterSearch } from "./openrouter.ts";

type Engine = "auto" | "openrouter" | "fallback";

interface WebSearchArgs {
    readonly query: string;
    readonly allowed_domains?: readonly string[];
    readonly blocked_domains?: readonly string[];
    readonly engine?: Engine;
}

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_LIMIT = 10;

export interface FallbackDeps {
    readonly resolveBrowser: (cfg: WebToolsConfig) => BrowserResolution;
    readonly render: RenderPage;
    readonly fetchBrave: (a: BraveSearchArgs) => Promise<ParseOutcome>;
    readonly fetchDuckDuckGo: (a: DdgSearchArgs) => Promise<ParseOutcome>;
}

export const defaultFallbackDeps: FallbackDeps = {
    resolveBrowser: (cfg) => resolveBrowser(cfg, systemDiscoveryDeps()),
    render: renderPage,
    fetchBrave: runBraveSearch,
    fetchDuckDuckGo: runDuckDuckGoSearch,
};

interface Attempt {
    readonly label: string;
    readonly run: () => Promise<ParseOutcome>;
}

// Browser first: Brave answers Bun's fetch with 429 after about one search —
// it keys on the TLS/HTTP fingerprint, not the user agent — while a real
// Chrome from the same IP is served normally. The fetch scrapers stay as the
// tail of the chain for machines with no browser. DuckDuckGo leads each pair
// because Brave now cloaks every result link behind a per-click `/go/v1/`
// token (2026-12), so a Brave page yields no usable URL and only costs a
// round trip; it stays in the chain in case that changes.
const fallbackSearch = async (
    args: WebSearchArgs,
    ctx: ToolContext,
    reason: string,
    deps: FallbackDeps,
): Promise<ToolResult<string>> => {
    const cfg = ctx.config.webTools ?? {};
    const fallback = cfg.searchFallback ?? "duckduckgo";
    if (fallback === "off") {
        return {
            ok: false,
            error: `WebSearch unavailable: ${reason}. Enable a fallback by setting webTools.searchFallback to "duckduckgo" in ~/.ye/config.json.`,
        };
    }

    const sharedArgs = {
        query: args.query,
        ...(args.allowed_domains ? { allowedDomains: args.allowed_domains } : {}),
        ...(args.blocked_domains ? { blockedDomains: args.blocked_domains } : {}),
        maxBytes: cfg.maxFetchBytes ?? DEFAULT_MAX_BYTES,
        limit: DEFAULT_LIMIT,
        config: cfg,
        signal: ctx.signal,
    } as const;

    const browser = deps.resolveBrowser(cfg);
    const attempts: Attempt[] = [];
    if (browser.ok) {
        for (const engine of ["duckduckgo", "brave"] as const) {
            attempts.push({
                label: `${engine} (browser)`,
                run: () => runBrowserSearch(engine, sharedArgs, browser, deps.render),
            });
        }
    }
    attempts.push({ label: "duckduckgo", run: () => deps.fetchDuckDuckGo(sharedArgs) });
    attempts.push({ label: "brave", run: () => deps.fetchBrave(sharedArgs) });

    const failures: string[] = [];
    for (const [i, attempt] of attempts.entries()) {
        if (ctx.signal.aborted) return { ok: false, error: "WebSearch aborted" };
        ctx.emitProgress?.([`querying ${attempt.label} · ${args.query}`]);
        const outcome = await attempt.run();
        if (outcome.ok) {
            ctx.emitProgress?.([`got ${outcome.results.length} results from ${attempt.label}`]);
            const lines = outcome.results.map((r) =>
                r.snippet ? `- [${r.title}](${r.url})\n  ${r.snippet}` : `- [${r.title}](${r.url})`,
            );
            return { ok: true, value: [`results from ${attempt.label}`, ...lines].join("\n") };
        }
        failures.push(`${attempt.label}: ${outcome.error}`);
        const next = attempts[i + 1];
        if (next !== undefined) {
            ctx.emitProgress?.([
                `${attempt.label} failed (${outcome.error}); falling back to ${next.label}`,
            ]);
        }
    }

    return {
        ok: false,
        error: `WebSearch: all providers failed — ${reason}; ${failures.join("; ")}`,
    };
};

const execute = async (
    rawArgs: unknown,
    ctx: ToolContext,
    deps: FallbackDeps,
): Promise<ToolResult<string>> => {
    const v = validateArgs<WebSearchArgs>(rawArgs, WebSearchTool.schema);
    if (!v.ok) return v;
    const query = v.value.query.trim();
    if (query.length < 2) return { ok: false, error: "query must be at least 2 chars" };
    const engine: Engine = v.value.engine ?? "auto";
    const normalized: WebSearchArgs = { ...v.value, query, engine };

    if (engine === "fallback") {
        ctx.emitProgress?.(["engine=fallback · skipping server-side search"]);
        return fallbackSearch(normalized, ctx, "engine=fallback requested", deps);
    }

    if (ctx.provider.capabilities.serverSideWebSearch) {
        if (ctx.provider.id === "anthropic") {
            ctx.emitProgress?.([`querying anthropic web_search · ${query}`]);
            const text = await runAnthropicSearch({
                provider: ctx.provider,
                model: ctx.activeModel,
                query,
                ...(normalized.allowed_domains
                    ? { allowedDomains: normalized.allowed_domains }
                    : {}),
                ...(normalized.blocked_domains
                    ? { blockedDomains: normalized.blocked_domains }
                    : {}),
                signal: ctx.signal,
                sessionId: ctx.sessionId,
                projectId: ctx.projectId,
            });
            if (text.length === 0) {
                return { ok: false, error: "anthropic search returned empty response" };
            }
            return { ok: true, value: text };
        }

        if (ctx.provider.id === "openrouter") {
            ctx.emitProgress?.([`querying openrouter:web_search · ${query}`]);
            try {
                const result = await runOpenRouterSearch({
                    provider: ctx.provider,
                    model: ctx.activeModel,
                    query,
                    maxResults: DEFAULT_LIMIT,
                    ...(normalized.allowed_domains
                        ? { allowedDomains: normalized.allowed_domains }
                        : {}),
                    ...(normalized.blocked_domains
                        ? { blockedDomains: normalized.blocked_domains }
                        : {}),
                    signal: ctx.signal,
                    sessionId: ctx.sessionId,
                    projectId: ctx.projectId,
                });
                if (result.text.length > 0) {
                    ctx.emitProgress?.([
                        `openrouter:web_search · ${result.citations.length} citations`,
                    ]);
                    return { ok: true, value: result.text };
                }
                ctx.emitProgress?.(["openrouter:web_search returned empty; falling back"]);
                return fallbackSearch(
                    normalized,
                    ctx,
                    "openrouter:web_search returned empty",
                    deps,
                );
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                ctx.emitProgress?.([`openrouter:web_search failed (${msg}); falling back`]);
                return fallbackSearch(normalized, ctx, msg, deps);
            }
        }
    }

    return fallbackSearch(normalized, ctx, "no server-side web search on active provider", deps);
};

export const makeWebSearchTool = (deps: FallbackDeps): Tool => ({
    name: "WebSearch",
    description:
        "Search the web. Returns a markdown list of `- [title](url)`, each with a one-line description under it where the engine gives one; Brave/DuckDuckGo results are headed by a `results from <engine>` line. " +
        "After answering with search results you MUST include a `Sources:` section with each cited URL as a markdown link. " +
        "\n\n" +
        "Engines: `auto` (default) uses the provider's built-in search if available; `openrouter` forces OpenRouter's server-side search (Exa/Parallel/native, with cited URLs); `fallback` forces Brave→DuckDuckGo (through a headless browser when one is installed). " +
        'If results look wrong or contain opaque redirect URLs (e.g. vertexaisearch.cloud.google.com/grounding-api-redirect/…), retry with `engine: "fallback"`. ' +
        "Follow up with WebFetch on selected results to read content — pick the WebFetch engine based on whether the page is a SPA (use openrouter) or static text (use local).",
    annotations: { readOnlyHint: true },
    schema: {
        type: "object",
        required: ["query"],
        properties: {
            query: { type: "string" },
            allowed_domains: { type: "array", items: { type: "string" } },
            blocked_domains: { type: "array", items: { type: "string" } },
            engine: {
                type: "string",
                enum: ["auto", "openrouter", "fallback"],
                description:
                    "auto (default): provider built-in if available, else Brave/DuckDuckGo. openrouter: force the OpenRouter server-side tool. fallback: force Brave/DuckDuckGo.",
            },
        },
    },
    execute: (rawArgs, ctx) => execute(rawArgs, ctx, deps),
});

export const WebSearchTool: Tool = makeWebSearchTool(defaultFallbackDeps);
