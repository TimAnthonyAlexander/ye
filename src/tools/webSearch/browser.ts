import type { BrowserTarget, RenderPage } from "../../browser/index.ts";
import { braveSearchUrl, braveStatusError, parseBraveHtml } from "./brave.ts";
import {
    duckDuckGoSearchUrl,
    parseDuckDuckGoHtml,
    type ParseOutcome,
    type ResultFilter,
} from "./duckduckgo.ts";

export type SearchEngineName = "brave" | "duckduckgo";

export interface BrowserSearchArgs extends ResultFilter {
    readonly query: string;
    readonly maxBytes: number;
    readonly signal: AbortSignal;
}

const statusError = (engine: SearchEngineName, status: number): string | null => {
    if (engine === "brave") return braveStatusError(status);
    return status >= 200 && status <= 299 ? null : `duckduckgo http ${status}`;
};

export const runBrowserSearch = async (
    engine: SearchEngineName,
    a: BrowserSearchArgs,
    target: BrowserTarget,
    render: RenderPage,
): Promise<ParseOutcome> => {
    const url = engine === "brave" ? braveSearchUrl(a.query) : duckDuckGoSearchUrl(a.query);
    const page = await render(target, url, { signal: a.signal, maxBytes: a.maxBytes });
    if (!page.ok) return { ok: false, error: `${engine}: ${page.error}` };
    const bad = page.status !== null ? statusError(engine, page.status) : null;
    if (bad !== null) return { ok: false, error: bad };
    return engine === "brave" ? parseBraveHtml(page.html, a) : parseDuckDuckGoHtml(page.html, a);
};
