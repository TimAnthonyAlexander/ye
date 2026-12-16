import { describe, expect, test } from "bun:test";
import { kindFromPath, resolveBrowser, type DiscoveryDeps } from "./discover.ts";

const deps = (
    platform: NodeJS.Platform,
    present: readonly string[],
    onPath: Readonly<Record<string, string>> = {},
    env: Readonly<Record<string, string>> = {},
): DiscoveryDeps => ({
    platform,
    env,
    home: "/Users/me",
    exists: (p) => present.includes(p),
    which: (name) => onPath[name] ?? null,
});

const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const MAC_BRAVE = "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
const MAC_EDGE = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
const MAC_USER_CHROMIUM = "/Users/me/Applications/Chromium.app/Contents/MacOS/Chromium";

describe("resolveBrowser — macOS", () => {
    test("Chrome wins over everything else installed", () => {
        const r = resolveBrowser(undefined, deps("darwin", [MAC_EDGE, MAC_BRAVE, MAC_CHROME]));
        expect(r).toEqual({ ok: true, path: MAC_CHROME, kind: "chrome", source: "detected" });
    });

    test("Chromium in ~/Applications beats Brave and Edge", () => {
        const r = resolveBrowser(
            undefined,
            deps("darwin", [MAC_EDGE, MAC_BRAVE, MAC_USER_CHROMIUM]),
        );
        expect(r).toMatchObject({ ok: true, path: MAC_USER_CHROMIUM, kind: "chromium" });
    });

    test("Brave before Edge", () => {
        const r = resolveBrowser(undefined, deps("darwin", [MAC_EDGE, MAC_BRAVE]));
        expect(r).toMatchObject({ ok: true, kind: "brave" });
    });

    test("nothing installed", () => {
        const r = resolveBrowser(undefined, deps("darwin", []));
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toContain("no Chrome");
    });

    test("never consults PATH on macOS", () => {
        const r = resolveBrowser(
            undefined,
            deps("darwin", [], { "google-chrome": "/usr/local/bin/google-chrome" }),
        );
        expect(r.ok).toBe(false);
    });
});

describe("resolveBrowser — Linux", () => {
    test("follows the binary-name order", () => {
        const r = resolveBrowser(
            undefined,
            deps("linux", [], {
                "microsoft-edge": "/usr/bin/microsoft-edge",
                "chromium-browser": "/usr/bin/chromium-browser",
                "google-chrome-stable": "/usr/bin/google-chrome-stable",
            }),
        );
        expect(r).toEqual({
            ok: true,
            path: "/usr/bin/google-chrome-stable",
            kind: "chrome",
            source: "detected",
        });
    });

    test("falls through to Edge", () => {
        const r = resolveBrowser(
            undefined,
            deps("linux", [], { "microsoft-edge": "/usr/bin/microsoft-edge" }),
        );
        expect(r).toMatchObject({ ok: true, kind: "edge" });
    });
});

describe("resolveBrowser — Windows", () => {
    const env = {
        ProgramFiles: "C:\\Program Files",
        "ProgramFiles(x86)": "C:\\Program Files (x86)",
        LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
    };

    test("per-user Chrome install is found", () => {
        const path = "C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
        const r = resolveBrowser(undefined, deps("win32", [path], {}, env));
        expect(r).toMatchObject({ ok: true, path, kind: "chrome" });
    });

    test("Edge in Program Files (x86)", () => {
        const path = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
        const r = resolveBrowser(undefined, deps("win32", [path], {}, env));
        expect(r).toMatchObject({ ok: true, path, kind: "edge" });
    });

    test("an unset environment variable is skipped, not joined as 'undefined'", () => {
        const r = resolveBrowser(
            undefined,
            deps("win32", ["undefined\\Google\\Chrome\\Application\\chrome.exe"]),
        );
        expect(r.ok).toBe(false);
    });
});

describe("resolveBrowser — config", () => {
    test("browser off disables discovery", () => {
        const r = resolveBrowser({ browser: "off" }, deps("darwin", [MAC_CHROME]));
        expect(r).toEqual({ ok: false, reason: "webTools.browser is off" });
    });

    test("browserPath wins over discovery", () => {
        const r = resolveBrowser({ browserPath: MAC_EDGE }, deps("darwin", [MAC_CHROME, MAC_EDGE]));
        expect(r).toEqual({ ok: true, path: MAC_EDGE, kind: "edge", source: "configured" });
    });

    test("a missing browserPath is reported, not silently replaced", () => {
        const r = resolveBrowser({ browserPath: "/opt/none/chrome" }, deps("darwin", [MAC_CHROME]));
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toContain("/opt/none/chrome");
    });

    test("browserPath expands ~", () => {
        const r = resolveBrowser(
            { browserPath: "~/bin/chromium" },
            deps("linux", ["/Users/me/bin/chromium"]),
        );
        expect(r).toMatchObject({ ok: true, path: "/Users/me/bin/chromium", kind: "chromium" });
    });

    test("off beats browserPath", () => {
        const r = resolveBrowser(
            { browser: "off", browserPath: MAC_CHROME },
            deps("darwin", [MAC_CHROME]),
        );
        expect(r.ok).toBe(false);
    });
});

test("kindFromPath", () => {
    expect(kindFromPath("C:\\x\\msedge.exe")).toBe("edge");
    expect(kindFromPath("/usr/bin/brave-browser")).toBe("brave");
    expect(kindFromPath("/snap/bin/chromium")).toBe("chromium");
    expect(kindFromPath("/opt/google/chrome/chrome")).toBe("chrome");
});
