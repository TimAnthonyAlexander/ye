// What a llama-server says about itself on GET /v1/models: the model it serves
// (one, or several in router mode) and the context each slot has, `meta.n_ctx`.
// The model id is usually the GGUF path the server was started with, unless it
// was given `--alias`.

export const DEFAULT_LLAMA_URL = "http://localhost:8080";

// The model id used before the server has been asked. A server with one model
// answers any id with that model.
export const LLAMA_PLACEHOLDER_MODEL = "llama-server";

export interface LlamaModel {
    readonly id: string;
    readonly aliases: readonly string[];
    readonly label: string;
    readonly contextSize?: number;
}

export type LlamaProbe =
    | { readonly ok: true; readonly models: readonly LlamaModel[] }
    | {
          readonly ok: false;
          readonly reason: "unreachable" | "auth" | "http";
          readonly message: string;
      };

interface ModelsResponse {
    readonly data?: readonly {
        readonly id?: unknown;
        readonly aliases?: unknown;
        readonly meta?: { readonly n_ctx?: unknown };
    }[];
}

// The server root: what the user typed, without a trailing slash or `/v1`,
// so `http://host:8090/v1/` and `http://host:8090` name the same server.
export const normalizeLlamaUrl = (url: string): string =>
    url.trim().replace(/\/+$/, "").replace(/\/v1$/, "");

export const llamaModelLabel = (id: string): string => {
    const base = id.split(/[\\/]/).pop() ?? id;
    return base.replace(/\.gguf$/i, "") || id;
};

// Plain http to anything but this machine sends the key in the clear.
export const sendsKeyInClear = (url: string): boolean => {
    try {
        const u = new URL(url);
        return u.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    } catch {
        return false;
    }
};

export const parseLlamaModels = (json: unknown): LlamaModel[] => {
    const data = (json as ModelsResponse | null)?.data;
    if (!Array.isArray(data)) return [];
    const out: LlamaModel[] = [];
    for (const m of data) {
        if (typeof m?.id !== "string" || m.id.length === 0) continue;
        const aliases = Array.isArray(m.aliases)
            ? (m.aliases as readonly unknown[]).filter((a): a is string => typeof a === "string")
            : [];
        const nCtx = m.meta?.n_ctx;
        out.push({
            id: m.id,
            aliases,
            label: llamaModelLabel(m.id),
            ...(typeof nCtx === "number" && nCtx > 0 ? { contextSize: nCtx } : {}),
        });
    }
    return out;
};

export const findLlamaModel = (models: readonly LlamaModel[], id: string): LlamaModel | undefined =>
    models.find((m) => m.id === id || m.aliases.includes(id)) ??
    (models.length === 1 ? models[0] : undefined);

export const probeLlama = async (
    baseUrl: string,
    apiKey: string | undefined,
    timeoutMs = 10_000,
): Promise<LlamaProbe> => {
    const root = normalizeLlamaUrl(baseUrl);
    let res: Response;
    try {
        res = await fetch(`${root}/v1/models`, {
            headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (e) {
        return {
            ok: false,
            reason: "unreachable",
            message: `no answer from ${root}: ${e instanceof Error ? e.message : String(e)}`,
        };
    }
    if (res.status === 401 || res.status === 403) {
        return {
            ok: false,
            reason: "auth",
            message: apiKey
                ? `${root} refused the key (HTTP ${res.status})`
                : `${root} needs a key (HTTP ${res.status})`,
        };
    }
    if (!res.ok) {
        return { ok: false, reason: "http", message: `${root}/v1/models: HTTP ${res.status}` };
    }
    try {
        return { ok: true, models: parseLlamaModels(await res.json()) };
    } catch {
        return { ok: false, reason: "http", message: `${root}/v1/models did not answer JSON` };
    }
};
