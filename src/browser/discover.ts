import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { WebToolsConfig } from "../config/index.ts";

export type BrowserKind = "chrome" | "chromium" | "brave" | "edge";

export interface DiscoveryDeps {
    readonly platform: NodeJS.Platform;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly home: string;
    readonly exists: (path: string) => boolean;
    readonly which: (name: string) => string | null;
}

export type BrowserResolution =
    | {
          readonly ok: true;
          readonly path: string;
          readonly kind: BrowserKind;
          readonly source: "configured" | "detected";
      }
    | { readonly ok: false; readonly reason: string };

const ORDER: readonly BrowserKind[] = ["chrome", "chromium", "brave", "edge"];

const MAC_APPS: Readonly<Record<BrowserKind, string>> = {
    chrome: "Google Chrome.app/Contents/MacOS/Google Chrome",
    chromium: "Chromium.app/Contents/MacOS/Chromium",
    brave: "Brave Browser.app/Contents/MacOS/Brave Browser",
    edge: "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
};

const LINUX_BINARIES: Readonly<Record<BrowserKind, readonly string[]>> = {
    chrome: ["google-chrome", "google-chrome-stable"],
    chromium: ["chromium", "chromium-browser"],
    brave: ["brave-browser"],
    edge: ["microsoft-edge", "microsoft-edge-stable"],
};

const WINDOWS_SUFFIXES: Readonly<Record<BrowserKind, string>> = {
    chrome: "Google\\Chrome\\Application\\chrome.exe",
    chromium: "Chromium\\Application\\chrome.exe",
    brave: "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
    edge: "Microsoft\\Edge\\Application\\msedge.exe",
};

const candidatesFor = (kind: BrowserKind, deps: DiscoveryDeps): readonly string[] => {
    if (deps.platform === "darwin") {
        return [
            join("/Applications", MAC_APPS[kind]),
            join(deps.home, "Applications", MAC_APPS[kind]),
        ];
    }
    if (deps.platform === "win32") {
        const roots = [
            deps.env["ProgramFiles"],
            deps.env["ProgramFiles(x86)"],
            deps.env["LOCALAPPDATA"],
        ].filter((r): r is string => r !== undefined && r.length > 0);
        return roots.map((root) => `${root}\\${WINDOWS_SUFFIXES[kind]}`);
    }
    return [];
};

export const kindFromPath = (path: string): BrowserKind => {
    const name = basename(path).toLowerCase();
    if (name.includes("edge")) return "edge";
    if (name.includes("brave")) return "brave";
    if (name.includes("chromium")) return "chromium";
    return "chrome";
};

export const resolveBrowser = (
    cfg: WebToolsConfig | undefined,
    deps: DiscoveryDeps,
): BrowserResolution => {
    if (cfg?.browser === "off") return { ok: false, reason: "webTools.browser is off" };

    if (cfg?.browserPath !== undefined) {
        const forced = cfg.browserPath.startsWith("~/")
            ? join(deps.home, cfg.browserPath.slice(2))
            : cfg.browserPath;
        return deps.exists(forced)
            ? { ok: true, path: forced, kind: kindFromPath(forced), source: "configured" }
            : { ok: false, reason: `webTools.browserPath ${forced} does not exist` };
    }

    for (const kind of ORDER) {
        if (deps.platform === "linux" || deps.platform === "freebsd") {
            for (const name of LINUX_BINARIES[kind]) {
                const found = deps.which(name);
                if (found !== null) return { ok: true, path: found, kind, source: "detected" };
            }
            continue;
        }
        for (const candidate of candidatesFor(kind, deps)) {
            if (deps.exists(candidate)) {
                return { ok: true, path: candidate, kind, source: "detected" };
            }
        }
    }
    return { ok: false, reason: "no Chrome, Chromium, Brave or Edge installation found" };
};

export const systemDiscoveryDeps = (): DiscoveryDeps => ({
    platform: process.platform,
    env: process.env,
    home: homedir(),
    exists: existsSync,
    which: (name) => Bun.which(name),
});
