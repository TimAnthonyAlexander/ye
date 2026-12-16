// dario advertises what it can serve on GET /v1/models: Claude's live catalogue
// (with a baked-in fallback, and a `[1m]` twin for every non-haiku id) owned by
// `anthropic`, and the ChatGPT seat's own model list owned by `openai`. Both
// subscriptions ride the one endpoint, so each provider takes its half.
export type DarioFamily = "claude" | "chatgpt";

const DISCOVERY_TIMEOUT_MS = 3_000;

interface ModelsBody {
    readonly data?: readonly { readonly id?: unknown; readonly owned_by?: unknown }[];
}

export const belongsTo = (family: DarioFamily, id: string, ownedBy: unknown): boolean =>
    family === "chatgpt"
        ? ownedBy === "openai"
        : // Aliases (`opus`, `fable1m`) and a preset backend's ids are advertised
          // too; only real Claude ids size their window by the `[1m]` rule.
          ownedBy !== "openai" && id.startsWith("claude-");

export type ModelsFetcher = (url: string, init?: RequestInit) => Promise<Response>;

// Throws on transport failure or a non-2xx, like fetchOllamaTags: the caller
// owns the "showing the built-in list" message.
export const fetchDarioModels = async (
    proxyUrl: string,
    family: DarioFamily,
    opts: { fetch?: ModelsFetcher; apiKey?: string; timeoutMs?: number } = {},
): Promise<readonly string[]> => {
    const f = opts.fetch ?? ((url, init) => fetch(url, init));
    const res = await f(`${proxyUrl.replace(/\/+$/, "")}/v1/models`, {
        headers: opts.apiKey ? { "x-api-key": opts.apiKey } : {},
        signal: AbortSignal.timeout(opts.timeoutMs ?? DISCOVERY_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`dario /v1/models HTTP ${res.status}`);
    const body = (await res.json()) as ModelsBody;
    const ids: string[] = [];
    for (const entry of body.data ?? []) {
        if (typeof entry.id !== "string" || entry.id.length === 0) continue;
        if (!belongsTo(family, entry.id, entry.owned_by)) continue;
        if (!ids.includes(entry.id)) ids.push(entry.id);
    }
    return ids;
};

// The last list each family discovered this process. Sync readers — the title
// pick, the status line — use it instead of blocking on the proxy.
const discovered = new Map<DarioFamily, readonly string[]>();

export const rememberDarioModels = (family: DarioFamily, ids: readonly string[]): void => {
    discovered.set(family, ids);
};

export const discoveredDarioModels = (family: DarioFamily): readonly string[] =>
    discovered.get(family) ?? [];

export const refreshDarioModels = async (
    proxyUrl: string,
    family: DarioFamily,
    opts: { fetch?: ModelsFetcher; apiKey?: string } = {},
): Promise<readonly string[] | null> => {
    try {
        const ids = await fetchDarioModels(proxyUrl, family, opts);
        rememberDarioModels(family, ids);
        return ids;
    } catch {
        return null;
    }
};
