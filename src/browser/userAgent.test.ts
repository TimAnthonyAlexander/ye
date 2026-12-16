import { describe, expect, test } from "bun:test";
import { presentedIdentity } from "./userAgent.ts";

const RAW =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) HeadlessChrome/143.0.7499.40 Safari/537.36";

describe("presentedIdentity", () => {
    test("drops the Headless marker and keeps the running version", () => {
        const id = presentedIdentity(
            RAW,
            "HeadlessChrome/143.0.7499.40",
            "chrome",
            "darwin",
            "arm64",
        );
        expect(id.userAgent).toBe(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/143.0.7499.40 Safari/537.36",
        );
        expect(id.userAgent).not.toContain("Headless");
        expect(id.acceptLanguage).toBe("en-US,en;q=0.9");
        expect(id.platform).toBe("MacIntel");
    });

    test("client hints carry the same version and the browser's own brand", () => {
        const id = presentedIdentity(
            RAW,
            "HeadlessChrome/143.0.7499.40",
            "chrome",
            "darwin",
            "arm64",
        );
        const meta = id.userAgentMetadata;
        expect(meta.fullVersion).toBe("143.0.7499.40");
        expect(meta.brands.map((b) => b.brand)).toContain("Google Chrome");
        expect(meta.brands.find((b) => b.brand === "Chromium")?.version).toBe("143");
        expect(meta.fullVersionList.find((b) => b.brand === "Google Chrome")?.version).toBe(
            "143.0.7499.40",
        );
        expect(meta.brands.some((b) => b.brand.includes("Headless"))).toBe(false);
        expect(meta.platform).toBe("macOS");
        expect(meta.architecture).toBe("arm");
        expect(meta.mobile).toBe(false);
    });

    test("Edge and Chromium brand themselves, not as Google Chrome", () => {
        const edge = presentedIdentity(RAW, "HeadlessChrome/143.0.1.2", "edge", "win32", "x64");
        expect(edge.userAgentMetadata.brands.map((b) => b.brand)).toContain("Microsoft Edge");
        expect(edge.platform).toBe("Win32");
        expect(edge.userAgentMetadata.platform).toBe("Windows");
        expect(edge.userAgentMetadata.architecture).toBe("x86");

        const chromium = presentedIdentity(
            RAW,
            "HeadlessChrome/143.0.1.2",
            "chromium",
            "linux",
            "x64",
        );
        expect(chromium.userAgentMetadata.brands.map((b) => b.brand)).not.toContain(
            "Google Chrome",
        );
        expect(chromium.platform).toBe("Linux x86_64");
    });

    test("falls back to the UA version when the product string is empty", () => {
        const id = presentedIdentity(RAW, "", "chrome", "darwin", "arm64");
        expect(id.userAgentMetadata.fullVersion).toBe("143.0.7499.40");
    });
});
