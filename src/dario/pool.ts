import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fetchChatGptSeats, type ChatGptSeat } from "./accounts.ts";
import type { Fetcher } from "./install.ts";

const STATUS_TIMEOUT_MS = 3_000;
const TEST_TIMEOUT_MS = 30_000;
// The cheapest Claude a plan always has.
export const TEST_MODEL = "claude-haiku-5-5";

export interface ClaudeAccount {
    readonly alias: string;
    // Masked by dario: "ti***@gmail.com".
    readonly email: string | null;
    // dario's words: allowed, allowed_warning, rejected, auth-cooldown, …
    readonly status: string;
    // What dario says the account needs: none, wait, regrant.
    readonly action: string;
    readonly used5h: number | null;
    readonly used7d: number | null;
    readonly served: number;
    readonly limited: number;
    // Days until the sign-in runs out and has to be done again.
    readonly daysToSignIn: number | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown, fallback: string): string => (typeof v === "string" ? v : fallback);

export const parseClaudeAccounts = (body: unknown): readonly ClaudeAccount[] | null => {
    const accounts = (body as { accounts?: unknown } | null)?.accounts;
    if (!Array.isArray(accounts)) return null;
    const out: ClaudeAccount[] = [];
    for (const raw of accounts as unknown[]) {
        if (typeof raw !== "object" || raw === null) continue;
        const a = raw as Record<string, unknown>;
        if (typeof a["alias"] !== "string") continue;
        out.push({
            alias: a["alias"],
            email: typeof a["accountEmail"] === "string" ? a["accountEmail"] : null,
            status: str(a["status"], "unknown"),
            action: str(a["action"], "none"),
            used5h: num(a["util5h"]),
            used7d: num(a["util7d"]),
            served: num(a["requestCount"]) ?? 0,
            limited: num(a["rejectedCount"]) ?? 0,
            daysToSignIn: num(a["daysToWall"]),
        });
    }
    return out;
};

export const accountHeaders = (apiKey: string | undefined): Record<string, string> =>
    apiKey ? { "x-api-key": apiKey } : {};

// GET /accounts: the running proxy's own view of each Claude account, what
// `dario accounts list --live` prints. Null when the proxy cannot be asked.
export const fetchClaudeAccounts = async (
    baseUrl: string,
    opts: { fetch?: Fetcher; apiKey?: string } = {},
): Promise<readonly ClaudeAccount[] | null> => {
    const f = opts.fetch ?? ((url, init) => fetch(url, init));
    try {
        const res = await f(`${baseUrl}/accounts`, {
            headers: accountHeaders(opts.apiKey),
            signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        return parseClaudeAccounts(await res.json());
    } catch {
        return null;
    }
};

export const fetchChatGptAccounts = (
    baseUrl: string,
    opts: { fetch?: Fetcher; apiKey?: string } = {},
): Promise<readonly ChatGptSeat[] | null> =>
    fetchChatGptSeats(baseUrl, { ...opts, timeoutMs: STATUS_TIMEOUT_MS });

const aliasesIn = (dir: string): string[] => {
    try {
        return readdirSync(dir)
            .filter((name) => name.endsWith(".json"))
            .map((name) => name.slice(0, -".json".length))
            .sort();
    } catch {
        return [];
    }
};

// The accounts dario has on disk, for when the proxy is not running.
export const localAccounts = (
    home: string = homedir(),
): { readonly claude: readonly string[]; readonly chatgpt: readonly string[] } => ({
    claude: aliasesIn(join(home, ".dario", "accounts")),
    chatgpt: aliasesIn(join(home, ".dario", "codex-accounts")),
});

export type TestResult =
    | { readonly ok: true; readonly ms: number }
    | { readonly ok: false; readonly message: string };

// One tiny request through the proxy, to whichever account dario picks. dario
// cannot be told which account to use without its admin mode, so this proves
// that at least one answers, not that each does. `pin` names the account, for a
// proxy running in admin mode with that token.
export const testClaude = async (
    baseUrl: string,
    opts: {
        fetch?: Fetcher;
        apiKey?: string;
        now?: () => number;
        pin?: { readonly alias: string; readonly token: string };
    } = {},
): Promise<TestResult> => {
    const f = opts.fetch ?? ((url, init) => fetch(url, init));
    const now = opts.now ?? (() => performance.now());
    const start = now();
    let res: Response;
    try {
        res = await f(`${baseUrl}/v1/messages`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "anthropic-version": "2023-06-01",
                "x-dario-consumer": "ye",
                "x-api-key": opts.apiKey ?? "dario",
                ...(opts.pin
                    ? {
                          "x-dario-account": opts.pin.alias,
                          "x-dario-admin-token": opts.pin.token,
                      }
                    : {}),
            },
            body: JSON.stringify({
                model: TEST_MODEL,
                max_tokens: 8,
                messages: [{ role: "user", content: "Reply with OK." }],
            }),
            signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
        });
    } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    if (res.ok) return { ok: true, ms: Math.round(now() - start) };
    let detail = "";
    try {
        const body = (await res.json()) as { error?: { message?: unknown } };
        if (typeof body.error?.message === "string") detail = `: ${body.error.message}`;
    } catch {
        // No JSON body; the status says enough.
    }
    return { ok: false, message: `HTTP ${res.status}${detail}` };
};
