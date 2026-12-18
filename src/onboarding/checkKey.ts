export type KeyCheck = { readonly ok: true } | { readonly ok: false; readonly message: string };

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 10_000;

// One cheap authenticated read per API, each answering a bad key with 401:
// OpenRouter's key info, the model list everywhere else.
const requestFor = (
    providerId: string,
    baseUrl: string,
    key: string,
): { readonly url: string; readonly headers: Record<string, string> } | null => {
    const root = baseUrl.replace(/\/+$/, "");
    switch (providerId) {
        case "openrouter":
            return { url: `${root}/key`, headers: { Authorization: `Bearer ${key}` } };
        case "anthropic":
            return {
                url: `${root}/v1/models`,
                headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
            };
        case "openai":
        case "deepseek":
            return { url: `${root}/models`, headers: { Authorization: `Bearer ${key}` } };
        default:
            return null;
    }
};

// Whether the API takes the key, before it is saved: a typo shows up here and
// not on the first message.
export const checkApiKey = async (
    providerId: string,
    baseUrl: string,
    key: string,
    fetchImpl: Fetch = fetch,
): Promise<KeyCheck> => {
    const request = requestFor(providerId, baseUrl, key);
    if (request === null) return { ok: true };
    const host = new URL(request.url).host;
    let res: Response;
    try {
        res = await fetchImpl(request.url, {
            headers: request.headers,
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch (e) {
        return {
            ok: false,
            message: `Could not reach ${host}: ${e instanceof Error ? e.message : String(e)}`,
        };
    }
    if (res.ok) return { ok: true };
    if (res.status === 401 || res.status === 403) {
        return { ok: false, message: `${host} refused this key. Check it and paste it again.` };
    }
    return { ok: false, message: `${host} answered HTTP ${res.status}. Try again in a moment.` };
};
