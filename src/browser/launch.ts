import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { killGroup } from "../tools/bash/kill.ts";

const POLL_MS = 50;

export interface DevToolsEndpoint {
    readonly port: number;
    readonly path: string;
}

export interface LaunchedBrowser {
    readonly proc: Subprocess;
    readonly wsUrl: string;
    readonly profileDir: string;
}

export interface LaunchOptions {
    readonly profileRoot: string;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
    readonly onSpawn?: (proc: Subprocess, profileDir: string) => void;
}

// Chrome writes `<port>\n<browser websocket path>` into the profile once the
// debugging endpoint is listening, which is the only race-free way to learn a
// port chosen with --remote-debugging-port=0.
export const parseDevToolsActivePort = (text: string): DevToolsEndpoint | null => {
    const [portLine, pathLine] = text.split(/\r?\n/);
    const port = Number(portLine?.trim());
    const path = pathLine?.trim() ?? "";
    if (!Number.isInteger(port) || port <= 0 || port > 65_535) return null;
    if (!path.startsWith("/devtools/browser/")) return null;
    return { port, path };
};

export const browserArgs = (profileDir: string): readonly string[] => [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-component-update",
    "--disable-background-networking",
    "--disable-sync",
    "--disable-default-apps",
    "--disable-breakpad",
    "--disable-crash-reporter",
    "--metrics-recording-only",
    "--mute-audio",
    "--hide-scrollbars",
    // Keeps navigator.webdriver false; the debugging port alone sets it.
    "--disable-blink-features=AutomationControlled",
    // Without these macOS raises a Keychain prompt and Linux a keyring unlock
    // dialog the first time the profile touches its password store.
    "--use-mock-keychain",
    "--password-store=basic",
    "about:blank",
];

const isAlive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EPERM";
    }
};

// A profile is named after the Ye process that owns it, so one left behind by a
// crashed Ye is recognisable and removed by the next launch.
export const pruneStaleProfiles = (profileRoot: string): void => {
    let entries: string[];
    try {
        entries = readdirSync(profileRoot);
    } catch {
        return;
    }
    for (const name of entries) {
        const pid = Number(name);
        if (!Number.isInteger(pid) || pid === process.pid || isAlive(pid)) continue;
        rmSync(join(profileRoot, name), { recursive: true, force: true });
    }
};

export const removeProfile = (profileDir: string): void => {
    try {
        rmSync(profileDir, { recursive: true, force: true });
    } catch {
        // Chrome may still be releasing a file; the next launch prunes it.
    }
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export const launchBrowser = async (
    binary: string,
    opts: LaunchOptions,
): Promise<LaunchedBrowser> => {
    pruneStaleProfiles(opts.profileRoot);
    const profileDir = join(opts.profileRoot, String(process.pid));
    rmSync(profileDir, { recursive: true, force: true });
    mkdirSync(profileDir, { recursive: true });

    let proc: Subprocess;
    try {
        proc = Bun.spawn({
            cmd: [binary, ...browserArgs(profileDir)],
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
            detached: process.platform !== "win32",
        });
    } catch (error) {
        removeProfile(profileDir);
        throw new Error(`could not start ${binary}: ${String(error)}`);
    }

    opts.onSpawn?.(proc, profileDir);

    const fail = (message: string): never => {
        killGroup(proc, "SIGKILL");
        removeProfile(profileDir);
        throw new Error(message);
    };

    const portFile = join(profileDir, "DevToolsActivePort");
    const deadline = Date.now() + opts.timeoutMs;
    while (Date.now() < deadline) {
        if (opts.signal?.aborted) fail("aborted while starting the browser");
        if (proc.exitCode !== null || proc.signalCode !== null) {
            fail(`browser exited (${proc.exitCode ?? proc.signalCode}) before opening its port`);
        }
        let text: string | null = null;
        try {
            text = readFileSync(portFile, "utf8");
        } catch {
            // Not written yet.
        }
        const endpoint = text !== null ? parseDevToolsActivePort(text) : null;
        if (endpoint !== null) {
            return {
                proc,
                wsUrl: `ws://127.0.0.1:${endpoint.port}${endpoint.path}`,
                profileDir,
            };
        }
        await sleep(POLL_MS);
    }
    return fail(`browser did not open its debugging port within ${opts.timeoutMs}ms`);
};
