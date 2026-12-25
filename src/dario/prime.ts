import type { Fetcher } from "./install.ts";
import { accountHeaders, localAccounts, testClaude } from "./pool.ts";

const READ_TIMEOUT_MS = 3_000;

const inWords = (ms: number): string => {
    const hours = Math.round(ms / 3_600_000);
    if (hours < 1) return "under an hour";
    return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
};

// The token for dario's admin mode, which a request needs to name its account.
// Null below two accounts: there is nothing to order, and in admin mode a dario
// without any login stays up instead of exiting.
export const adminTokenFor = (
    claudeAccounts: number = localAccounts().claude.length,
): string | null =>
    claudeAccounts < 2 ? null : process.env["DARIO_ADMIN_TOKEN"] || crypto.randomUUID();

export const adminEnv = (token: string | null): Readonly<Record<string, string>> =>
    token === null ? {} : { DARIO_ADMIN: "1", DARIO_ADMIN_TOKEN: token };

interface Reading {
    readonly alias: string;
    readonly read: boolean;
    readonly resetInMs: number | null;
}

interface Pool {
    readonly strategy: unknown;
    readonly accounts: readonly Reading[];
}

const readPool = async (
    baseUrl: string,
    f: Fetcher,
    apiKey: string | undefined,
): Promise<Pool | null> => {
    try {
        const res = await f(`${baseUrl}/accounts`, {
            headers: accountHeaders(apiKey),
            signal: AbortSignal.timeout(READ_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        const body = (await res.json()) as { strategy?: unknown; accounts?: unknown };
        if (!Array.isArray(body.accounts)) return null;
        const accounts = (body.accounts as Record<string, unknown>[]).flatMap((a) =>
            typeof a["alias"] === "string"
                ? [
                      {
                          alias: a["alias"],
                          read: typeof a["lastObservedAt"] === "number",
                          resetInMs: typeof a["reset7dInMs"] === "number" ? a["reset7dInMs"] : null,
                      },
                  ]
                : [],
        );
        return { strategy: body.strategy, accounts };
    } catch {
        return null;
    }
};

// Under `expiring-first` dario spends the account whose week resets soonest,
// but it learns a reset only from a reply that account served and ranks one it
// has not read last. After a start that never corrects itself: the first
// account by name serves everything and the others are never read. So each
// unread account gets one tiny request of its own. Returns what to tell the
// user, or null when there was nothing to do.
export const primeAccounts = async (
    baseUrl: string,
    token: string,
    opts: { fetch?: Fetcher; apiKey?: string } = {},
): Promise<string | null> => {
    const f = opts.fetch ?? ((url, init) => fetch(url, init));
    const apiKey = opts.apiKey ?? process.env["DARIO_API_KEY"];
    const before = await readPool(baseUrl, f, apiKey);
    if (before === null || before.strategy !== "expiring-first") return null;
    if (before.accounts.length < 2) return null;
    const unread = before.accounts.filter((a) => !a.read);
    if (unread.length === 0) return null;

    await Promise.all(
        unread.map((a) =>
            testClaude(baseUrl, {
                fetch: f,
                ...(apiKey ? { apiKey } : {}),
                pin: { alias: a.alias, token },
            }),
        ),
    );

    const after = await readPool(baseUrl, f, apiKey);
    if (after === null) return null;
    const lines: string[] = [];
    const first = after.accounts
        .filter((a) => a.resetInMs !== null && a.resetInMs > 0)
        .sort((a, b) => a.resetInMs! - b.resetInMs!)[0];
    if (first !== undefined) {
        lines.push(
            `New chats use ${first.alias} first: its week resets soonest, in ${inWords(first.resetInMs!)}.`,
        );
    }
    const missing = after.accounts.filter((a) => a.resetInMs === null).map((a) => a.alias);
    if (missing.length > 0) {
        lines.push(
            `No weekly reset time for ${missing.join(", ")} yet; dario uses accounts without one last.`,
        );
    }
    return lines.length > 0 ? lines.join("\n") : null;
};
