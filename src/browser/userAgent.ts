import type { BrowserKind } from "./discover.ts";

export interface BrandVersion {
    readonly brand: string;
    readonly version: string;
}

export interface UserAgentMetadata {
    readonly brands: readonly BrandVersion[];
    readonly fullVersionList: readonly BrandVersion[];
    readonly fullVersion: string;
    readonly platform: string;
    readonly platformVersion: string;
    readonly architecture: string;
    readonly model: string;
    readonly mobile: boolean;
}

export interface PresentedIdentity {
    readonly userAgent: string;
    readonly acceptLanguage: string;
    readonly platform: string;
    readonly userAgentMetadata: UserAgentMetadata;
}

export const ACCEPT_LANGUAGE = "en-US,en;q=0.9";

const BRAND: Readonly<Record<BrowserKind, string | null>> = {
    chrome: "Google Chrome",
    chromium: null,
    brave: "Brave",
    edge: "Microsoft Edge",
};

// Headless Chrome announces itself in the UA string (`HeadlessChrome/131.0…`)
// and in its client-hint brands. Both are rewritten to what the same binary
// sends with a window, so the version always matches the browser actually
// running rather than a string that ages.
export const presentedIdentity = (
    rawUserAgent: string,
    product: string,
    kind: BrowserKind,
    platform: NodeJS.Platform,
    arch: string,
): PresentedIdentity => {
    const userAgent = rawUserAgent.replace(/HeadlessChrome\//g, "Chrome/");
    const fullVersion =
        /\/([\d.]+)/.exec(product)?.[1] ?? /Chrome\/([\d.]+)/.exec(userAgent)?.[1] ?? "";
    const major = fullVersion.split(".")[0] ?? "";
    const brand = BRAND[kind];
    const brandsFor = (version: string): readonly BrandVersion[] => [
        { brand: "Not_A Brand", version: version === major ? "99" : "99.0.0.0" },
        { brand: "Chromium", version },
        ...(brand !== null ? [{ brand, version }] : []),
    ];
    const hintPlatform =
        platform === "darwin" ? "macOS" : platform === "win32" ? "Windows" : "Linux";
    const navigatorPlatform =
        platform === "darwin" ? "MacIntel" : platform === "win32" ? "Win32" : "Linux x86_64";
    return {
        userAgent,
        acceptLanguage: ACCEPT_LANGUAGE,
        platform: navigatorPlatform,
        userAgentMetadata: {
            brands: brandsFor(major),
            fullVersionList: brandsFor(fullVersion),
            fullVersion,
            platform: hintPlatform,
            platformVersion: "",
            architecture: arch === "arm64" ? "arm" : "x86",
            model: "",
            mobile: false,
        },
    };
};
