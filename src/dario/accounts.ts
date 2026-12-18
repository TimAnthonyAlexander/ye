import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Fetcher } from "./install.ts";

const STATUS_TIMEOUT_MS = 1_500;

const nonEmptyDir = (dir: string): boolean => {
    try {
        return readdirSync(dir).some((name) => name.endsWith(".json"));
    } catch {
        return false;
    }
};

const keychainHasClaudeCode = (): boolean => {
    if (process.platform !== "darwin") return false;
    try {
        // No -w/-g: this asks whether the item exists without reading the
        // secret, so the keychain never raises an access prompt.
        return (
            Bun.spawnSync({
                cmd: ["security", "find-generic-password", "-s", "Claude Code-credentials"],
                stdio: ["ignore", "ignore", "ignore"],
            }).exitCode === 0
        );
    } catch {
        return false;
    }
};

// The places dario itself resolves a Claude login from, in its order: its own
// file, its pool, Claude Code's file, Claude Code's keychain item. Presence is
// all that is checked — whether the token still works is the proxy's call.
export const hasClaudeLogin = (home: string = homedir()): boolean =>
    existsSync(join(home, ".dario", "credentials.json")) ||
    nonEmptyDir(join(home, ".dario", "accounts")) ||
    existsSync(join(home, ".claude", ".credentials.json")) ||
    keychainHasClaudeCode();

// `dario add altman` stores one JSON file per seat here. Read only when the
// proxy is down; a running proxy is asked through GET /codex instead.
export const hasLocalChatGptAccount = (home: string = homedir()): boolean =>
    nonEmptyDir(join(home, ".dario", "codex-accounts"));

export interface ChatGptSeat {
    readonly alias: string;
    readonly status?: string;
    readonly models: readonly string[];
    // Why the last token refresh failed; set while the sign-in is broken.
    readonly lastRefreshError?: string;
}

// GET /codex reads only what dario holds on disk and in memory: no upstream
// call, no refresh, no token in the answer. Null means the proxy could not be
// asked (down, too old for the route, or keyed and refusing us).
export const fetchChatGptSeats = async (
    baseUrl: string,
    opts: { fetch?: Fetcher; apiKey?: string; timeoutMs?: number } = {},
): Promise<readonly ChatGptSeat[] | null> => {
    const f = opts.fetch ?? ((url, init) => fetch(url, init));
    try {
        const res = await f(`${baseUrl}/codex`, {
            headers: opts.apiKey ? { "x-api-key": opts.apiKey } : {},
            signal: AbortSignal.timeout(opts.timeoutMs ?? STATUS_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        const body = (await res.json()) as { accounts?: unknown };
        if (!Array.isArray(body.accounts)) return null;
        const seats: ChatGptSeat[] = [];
        for (const raw of body.accounts as unknown[]) {
            if (typeof raw !== "object" || raw === null) continue;
            const a = raw as {
                alias?: unknown;
                status?: unknown;
                models?: unknown;
                lastRefreshError?: unknown;
            };
            if (typeof a.alias !== "string") continue;
            seats.push({
                alias: a.alias,
                ...(typeof a.status === "string" ? { status: a.status } : {}),
                ...(typeof a.lastRefreshError === "string" && a.lastRefreshError.length > 0
                    ? { lastRefreshError: a.lastRefreshError }
                    : {}),
                models: Array.isArray(a.models)
                    ? a.models.filter((m): m is string => typeof m === "string")
                    : [],
            });
        }
        return seats;
    } catch {
        return null;
    }
};
