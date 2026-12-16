import { checkDomain } from "../webShared/domainGate.ts";
import type { ParseOutcome, ResultFilter, SearchResult } from "./duckduckgo.ts";

const ENDPOINT = "https://search.brave.com/search";

export const braveSearchUrl = (query: string): string =>
    `${ENDPOINT}?q=${encodeURIComponent(query)}&source=web`;

const USER_AGENT =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const ENTITIES: Record<string, string> = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#39;": "'",
    "&#x27;": "'",
    "&nbsp;": " ",
};

const decodeEntities = (s: string): string =>
    s.replace(/&(amp|lt|gt|quot|nbsp|#39|#x27);/g, (m) => ENTITIES[m] ?? m);

export interface BraveSearchArgs extends ResultFilter {
    readonly query: string;
    readonly maxBytes: number;
    readonly signal: AbortSignal;
}

// Brave wraps each web result in a div whose class is Svelte-hashed but whose
// `data-type="web"` attribute is the stable semantic anchor. The page is cut at
// those anchors and each block is read on its own: matching across the whole
// page once paired a cloaked result's title with the next absolute link on the
// page, which belonged to a different result. Within a block the first <a> is
// the destination and the title is the `title=""` attribute of
// `search-snippet-title`, entity-encoded but never truncated.
const BLOCK_MARKER = 'data-type="web"';
const FIRST_HREF_RE = /<a\b[^>]*\bhref="([^"]+)"/;
const TITLE_RE = /\bsearch-snippet-title\b[^>]*\btitle="([^"]+)"/;

// As of December 2026 Brave "url-cloaks" result links: the href is
// `/go/v1/<token>` (rewritten client-side to `/go/v1#<token>`), resolvable only
// through an interactive server exchange per click. No direct URL appears
// anywhere in the page, so a cloaked result is dropped rather than guessed.
const CLOAKED_PREFIX = "/go/";

// Cloudflare interstitials and Brave's own bot-challenge page. Any of these in
// the body means we never reached the result list — surface that distinctly so
// the chain caller knows to retry on the next provider.
const ANTIBOT_MARKERS = [
    "cf-challenge",
    "challenge-platform",
    "Just a moment",
    "Verifying you are human",
    "Please verify you are a human",
    "captcha-bypass",
];

export const braveStatusError = (status: number): string | null => {
    if (status === 429 || status === 403) return `brave rate-limited (http ${status})`;
    if (status < 200 || status > 299) return `brave http ${status}`;
    return null;
};

export const parseBraveHtml = (html: string, a: ResultFilter): ParseOutcome => {
    if (ANTIBOT_MARKERS.some((m) => html.includes(m))) {
        return { ok: false, error: "brave served an anti-bot challenge page", challenge: true };
    }

    const results: SearchResult[] = [];
    const seen = new Set<string>();
    let cloaked = 0;
    for (const block of html.split(BLOCK_MARKER).slice(1)) {
        const rawHref = decodeEntities(FIRST_HREF_RE.exec(block)?.[1] ?? "");
        if (rawHref.startsWith(CLOAKED_PREFIX)) {
            cloaked += 1;
            continue;
        }
        if (!/^https?:\/\//.test(rawHref)) continue;
        const href = rawHref;
        const title = decodeEntities(TITLE_RE.exec(block)?.[1] ?? "").trim();
        if (!title) continue;

        let host: string;
        try {
            host = new URL(href).hostname;
        } catch {
            continue;
        }
        const gate = checkDomain({
            host,
            ...(a.config ? { config: a.config } : {}),
            ...(a.allowedDomains ? { allowList: a.allowedDomains } : {}),
            ...(a.blockedDomains ? { blockList: a.blockedDomains } : {}),
        });
        if (!gate.ok) continue;

        if (seen.has(href)) continue;
        seen.add(href);
        results.push({ title, url: href });
        if (results.length >= a.limit) break;
    }

    if (results.length === 0 && cloaked > 0) {
        return {
            ok: false,
            error: `brave cloaked all ${cloaked} result links behind its /go/v1 redirector`,
        };
    }
    if (results.length === 0) {
        return {
            ok: false,
            error: "brave returned no parseable results — markup may have shifted",
        };
    }
    return { ok: true, results };
};

export const runBraveSearch = async (a: BraveSearchArgs): Promise<ParseOutcome> => {
    const url = braveSearchUrl(a.query);
    let res: Response;
    try {
        res = await fetch(url, {
            method: "GET",
            headers: {
                "user-agent": USER_AGENT,
                accept: "text/html,application/xhtml+xml",
                "accept-language": "en-US,en;q=0.9",
            },
            signal: a.signal,
        });
    } catch (err) {
        if (a.signal.aborted) return { ok: false, error: "aborted" };
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: `brave network: ${msg}` };
    }

    const statusError = braveStatusError(res.status);
    if (statusError !== null) return { ok: false, error: statusError };

    const reader = res.body?.getReader();
    if (!reader) return { ok: false, error: "brave: empty body" };
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
            total += value.byteLength;
            if (total > a.maxBytes) {
                try {
                    await reader.cancel();
                } catch {
                    /* ignore */
                }
                return { ok: false, error: `brave response > ${a.maxBytes} bytes` };
            }
            chunks.push(value);
        }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
    }
    const html = new TextDecoder("utf-8", { fatal: false }).decode(merged);
    return parseBraveHtml(html, a);
};
