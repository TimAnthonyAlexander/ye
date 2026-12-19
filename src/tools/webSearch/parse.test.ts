import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseBraveHtml } from "./brave.ts";
import { parseDuckDuckGoHtml } from "./duckduckgo.ts";

const fixture = (name: string): Promise<string> =>
    Bun.file(join(import.meta.dir, "fixtures", name)).text();

describe("parseBraveHtml", () => {
    test("pairs each title with the link of its own block", async () => {
        const out = parseBraveHtml(await fixture("brave-mixed.html"), {
            limit: 10,
            blockedDomains: ["spam.example"],
        });
        expect(out).toEqual({
            ok: true,
            results: [
                {
                    title: "GitHub - oven-sh/bun: Incredibly fast JavaScript runtime & toolkit",
                    url: "https://github.com/oven-sh/bun",
                },
                {
                    title: "Bun (software) - Wikipedia",
                    url: "https://en.wikipedia.org/wiki/Bun_(software)",
                },
            ],
        });
    });

    test("a cloaked result is dropped, never paired with a later absolute link", async () => {
        const out = parseBraveHtml(await fixture("brave-cloaked.html"), { limit: 10 });
        expect(out.ok).toBe(false);
        if (!out.ok) expect(out.error).toContain("cloaked all 2 result links");
    });

    test("respects the limit", async () => {
        const out = parseBraveHtml(await fixture("brave-mixed.html"), { limit: 1 });
        expect(out.ok && out.results.length).toBe(1);
    });

    test("challenge page is reported as a challenge", async () => {
        const out = parseBraveHtml(await fixture("brave-challenge.html"), { limit: 10 });
        expect(out).toMatchObject({ ok: false, challenge: true });
    });

    test("markup with no result blocks says so", () => {
        const out = parseBraveHtml("<html><body>nothing</body></html>", { limit: 10 });
        expect(out.ok).toBe(false);
        if (!out.ok) expect(out.error).toContain("no parseable results");
    });
});

describe("parseDuckDuckGoHtml", () => {
    test("unwraps the redirector, strips tags, decodes entities", async () => {
        const out = parseDuckDuckGoHtml(await fixture("ddg-results.html"), { limit: 10 });
        expect(out).toEqual({
            ok: true,
            results: [
                { title: "Bun — A fast all-in-one JavaScript runtime", url: "https://bun.sh/" },
                {
                    title: "Bun (software) - Wikipedia",
                    url: "https://en.wikipedia.org/wiki/Bun_(software)",
                },
                { title: "GitHub - oven-sh/bun & friends", url: "https://github.com/oven-sh/bun" },
            ],
        });
    });

    test("each result carries the description DuckDuckGo links to the same page", () => {
        const href = "//duckduckgo.com/l/?uddg=https%3A%2F%2Fbun.com%2Fblog%2Fbun%2Dv1.3&amp;rut=x";
        const html =
            `<a rel="nofollow" class="result__a" href="${href}">Bun 1.3 | Bun Blog</a>` +
            `<a class="result__snippet" href="${href}"><b>Bun</b> 1.3 adds   a SQL API &amp; Redis.</a>` +
            `<a rel="nofollow" class="result__a" href="https://example.com/x">No description</a>`;
        expect(parseDuckDuckGoHtml(html, { limit: 10 })).toEqual({
            ok: true,
            results: [
                {
                    title: "Bun 1.3 | Bun Blog",
                    url: "https://bun.com/blog/bun-v1.3",
                    snippet: "Bun 1.3 adds a SQL API & Redis.",
                },
                { title: "No description", url: "https://example.com/x" },
            ],
        });
    });

    test("allowed domains narrow the results", async () => {
        const out = parseDuckDuckGoHtml(await fixture("ddg-results.html"), {
            limit: 10,
            allowedDomains: ["github.com"],
        });
        expect(out.ok && out.results.map((r) => r.url)).toEqual(["https://github.com/oven-sh/bun"]);
    });

    test("anomaly page is reported as a challenge", async () => {
        const out = parseDuckDuckGoHtml(await fixture("ddg-anomaly.html"), { limit: 10 });
        expect(out).toMatchObject({ ok: false, challenge: true });
    });
});
