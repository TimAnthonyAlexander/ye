import type { Config } from "../config/index.ts";
import type { ConfigEdit } from "../config/edit.ts";
import { resolveApiKey } from "../providers/apiKey.ts";
import { LLAMA_PROVIDER_ID } from "../providers/llama/index.ts";
import {
    DEFAULT_LLAMA_URL,
    findLlamaModel,
    type LlamaProbe,
    normalizeLlamaUrl,
    probeLlama,
    sendsKeyInClear,
} from "../providers/llama/models.ts";
import type { SlashCommandContext, SlashCommandResult } from "./types.ts";

const DEFAULT_KEY_ENV = "LLAMA_API_KEY";

export const LLAMA_USAGE =
    "/provider llama [url <url> | key | key clear | status] — llama.cpp's llama-server";

interface LlamaSettings {
    readonly baseUrl: string;
    readonly apiKeyEnv: string;
    readonly apiKey: string | undefined;
    readonly keySource: "env" | "config" | "none";
}

export const llamaSettings = (config: Config): LlamaSettings => {
    const provCfg = config.providers[LLAMA_PROVIDER_ID];
    const apiKeyEnv = provCfg?.apiKeyEnv ?? DEFAULT_KEY_ENV;
    const fromEnv = process.env[apiKeyEnv];
    const apiKey = provCfg ? resolveApiKey(provCfg) : undefined;
    return {
        baseUrl: normalizeLlamaUrl(provCfg?.baseUrl ?? DEFAULT_LLAMA_URL),
        apiKeyEnv,
        apiKey,
        keySource: fromEnv && fromEnv.length > 0 ? "env" : apiKey !== undefined ? "config" : "none",
    };
};

// validate.ts rejects a provider block without baseUrl and apiKeyEnv, so every
// edit writes both, whatever it changes.
const blockEdits = (s: LlamaSettings, extra: readonly ConfigEdit[]): ConfigEdit[] => [
    { path: `providers.${LLAMA_PROVIDER_ID}.baseUrl`, value: s.baseUrl },
    { path: `providers.${LLAMA_PROVIDER_ID}.apiKeyEnv`, value: s.apiKeyEnv },
    ...extra,
];

export const parseLlamaUrl = (raw: string): string | null => {
    const trimmed = raw.trim();
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    try {
        const u = new URL(withScheme);
        if (u.protocol !== "http:" && u.protocol !== "https:") return null;
        if (u.hostname.length === 0) return null;
        return normalizeLlamaUrl(`${u.protocol}//${u.host}${u.pathname}`);
    } catch {
        return null;
    }
};

export const describeProbe = (probe: LlamaProbe, keySource: LlamaSettings["keySource"]): string => {
    if (!probe.ok) {
        if (probe.reason === "auth") {
            return keySource === "none"
                ? `${probe.message}. Set one with /provider llama key.`
                : `${probe.message}. Set the right one with /provider llama key.`;
        }
        return probe.message;
    }
    if (probe.models.length === 0) return "server answered, but lists no model";
    return probe.models
        .map((m) => {
            const ctx =
                m.contextSize !== undefined ? `, ${Math.round(m.contextSize / 1024)}k context` : "";
            return `serves ${m.label}${ctx}`;
        })
        .join("\n");
};

const clearTextWarning = (s: LlamaSettings): string | null =>
    s.apiKey !== undefined && sendsKeyInClear(s.baseUrl)
        ? `Warning: ${s.baseUrl} is plain http to another machine, so the key travels unencrypted.`
        : null;

const statusLines = (s: LlamaSettings, probe: LlamaProbe): string[] => {
    const key =
        s.keySource === "env"
            ? `from $${s.apiKeyEnv}`
            : s.keySource === "config"
              ? "saved in ~/.ye/config.json"
              : "none";
    const lines = [`llama-server ${s.baseUrl}`, `key: ${key}`, describeProbe(probe, s.keySource)];
    const warning = clearTextWarning(s);
    if (warning) lines.push(warning);
    return lines;
};

// After the URL or key changed while llama is the active provider: rebuild it,
// and move off a model the server does not serve (the placeholder included).
const adoptIfActive = async (ctx: SlashCommandContext, probe: LlamaProbe): Promise<void> => {
    if (ctx.providerId !== LLAMA_PROVIDER_ID) return;
    if (probe.ok && probe.models.length > 0) {
        const served = probe.models.some(
            (m) => m.id === ctx.model || m.aliases.includes(ctx.model),
        );
        if (!served) await ctx.setModel(probe.models[0]!.id);
    }
    await ctx.reloadProvider();
};

const setUrl = async (raw: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
    const url = parseLlamaUrl(raw);
    if (url === null) {
        return {
            kind: "error",
            message: `Not an http(s) URL: "${raw}". Example: /provider llama url http://10.0.0.5:8080`,
        };
    }
    const before = llamaSettings(ctx.config);
    const next = { ...before, baseUrl: url };
    await ctx.saveConfigEdits(blockEdits(next, []));
    const probe = await probeLlama(url, next.apiKey);
    ctx.addSystemMessage(
        [`llama-server URL → ${url}.`, ...statusLines(next, probe).slice(1)].join("\n"),
    );
    await adoptIfActive(ctx, probe);
    return { kind: "ok" };
};

const setKey = async (ctx: SlashCommandContext): Promise<SlashCommandResult> => {
    const s = llamaSettings(ctx.config);
    const entered = await ctx.askSecret(
        "llama-server API key",
        `The key ${s.baseUrl} was started with (--api-key). It is saved to ~/.ye/config.json ` +
            `(chmod 0600); $${s.apiKeyEnv} still wins when set. Press Esc to cancel.`,
    );
    const key = entered?.trim() ?? "";
    if (key.length === 0) return { kind: "ok" };
    await ctx.saveConfigEdits(
        blockEdits(s, [{ path: `providers.${LLAMA_PROVIDER_ID}.apiKey`, value: key }]),
    );
    const next = llamaSettings({
        ...ctx.config,
        providers: {
            ...ctx.config.providers,
            [LLAMA_PROVIDER_ID]: { baseUrl: s.baseUrl, apiKeyEnv: s.apiKeyEnv, apiKey: key },
        },
    });
    const probe = await probeLlama(next.baseUrl, next.apiKey);
    const lines = ["llama-server key saved.", ...statusLines(next, probe).slice(1)];
    if (s.keySource === "env") lines.push(`$${s.apiKeyEnv} is set and is used instead.`);
    ctx.addSystemMessage(lines.join("\n"));
    await adoptIfActive(ctx, probe);
    return { kind: "ok" };
};

const clearKey = async (ctx: SlashCommandContext): Promise<SlashCommandResult> => {
    const s = llamaSettings(ctx.config);
    await ctx.saveConfigEdits(
        blockEdits(s, [{ path: `providers.${LLAMA_PROVIDER_ID}.apiKey`, value: undefined }]),
    );
    ctx.addSystemMessage(
        s.keySource === "env"
            ? `Saved llama-server key removed. $${s.apiKeyEnv} is still set and still used.`
            : "Saved llama-server key removed.",
    );
    if (ctx.providerId === LLAMA_PROVIDER_ID) await ctx.reloadProvider();
    return { kind: "ok" };
};

const showStatus = async (ctx: SlashCommandContext): Promise<SlashCommandResult> => {
    const s = llamaSettings(ctx.config);
    const probe = await probeLlama(s.baseUrl, s.apiKey);
    const lines = statusLines(s, probe);
    if (ctx.providerId === LLAMA_PROVIDER_ID && probe.ok) {
        const active = findLlamaModel(probe.models, ctx.model);
        if (active === undefined) lines.push(`The active model ${ctx.model} is not served there.`);
    }
    ctx.addSystemMessage(lines.join("\n"));
    return { kind: "ok" };
};

// Switching checks the server first: a llama provider pointing at nothing
// would fail every turn, so the switch is refused with the command that fixes it.
export const switchToLlama = async (ctx: SlashCommandContext): Promise<SlashCommandResult> => {
    if (ctx.providerId === LLAMA_PROVIDER_ID) return showStatus(ctx);
    const s = llamaSettings(ctx.config);
    const probe = await probeLlama(s.baseUrl, s.apiKey);
    if (!probe.ok) {
        const fix =
            probe.reason === "auth"
                ? "Set the key with /provider llama key, then run /provider llama again."
                : "Point Ye at your server with /provider llama url <url>, then run /provider llama again.";
        return { kind: "error", message: `${describeProbe(probe, s.keySource)}. ${fix}` };
    }
    try {
        await ctx.setProvider(LLAMA_PROVIDER_ID);
    } catch (e) {
        return { kind: "error", message: e instanceof Error ? e.message : String(e) };
    }
    const lines = [`Provider → llama (${s.baseUrl}).`, describeProbe(probe, s.keySource)];
    const warning = clearTextWarning(s);
    if (warning) lines.push(warning);
    ctx.addSystemMessage(lines.join("\n"));
    return { kind: "ok" };
};

export const runLlamaSubcommand = async (
    rest: string,
    ctx: SlashCommandContext,
): Promise<SlashCommandResult> => {
    const [sub = "", ...args] = rest
        .trim()
        .split(/\s+/)
        .filter((w) => w.length > 0);
    switch (sub.toLowerCase()) {
        case "":
            return switchToLlama(ctx);
        case "url":
            if (args.length === 0) {
                return { kind: "error", message: "Usage: /provider llama url <url>" };
            }
            return setUrl(args.join(""), ctx);
        case "key":
            if (args[0]?.toLowerCase() === "clear") return clearKey(ctx);
            if (args.length > 0) {
                return {
                    kind: "error",
                    message:
                        "Run /provider llama key without the key: it asks for it masked, so it stays out of your prompt history.",
                };
            }
            return setKey(ctx);
        case "status":
            return showStatus(ctx);
        default:
            return { kind: "error", message: `Unknown llama option "${sub}". ${LLAMA_USAGE}` };
    }
};
