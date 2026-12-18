import { loadConfig } from "../config/index.ts";
import { findModel, listModels, resolveApiKey } from "../providers/index.ts";
import {
    type DarioFamily,
    fetchDarioModels,
    rememberDarioModels,
} from "../providers/dario/discovery.ts";
import { LLAMA_PROVIDER_ID } from "../providers/llama/index.ts";
import { llamaModelLabel, probeLlama } from "../providers/llama/models.ts";
import { fetchOllamaTags, type OllamaTag } from "../providers/ollama/models.ts";
import { describeProbe, llamaSettings } from "./llama.ts";
import {
    findFreeModelLabel,
    loadFreeModelsCache,
    refreshFreeModels,
} from "../providers/openrouter/freeModels.ts";
import type {
    PickerOption,
    SlashCommand,
    SlashCommandContext,
    SlashCommandResult,
} from "./types.ts";

const REFRESH_FREE_ID = "__refresh_free__";
const HDR_STATIC_ID = "__hdr_static__";
const HDR_FREE_ID = "__hdr_free__";
const HDR_OLLAMA_LOCAL_ID = "__hdr_ollama_local__";
const HDR_OLLAMA_DEFAULTS_ID = "__hdr_ollama_defaults__";
const HDR_DARIO_LIVE_ID = "__hdr_dario_live__";
const HDR_DARIO_BUILTIN_ID = "__hdr_dario_builtin__";

export const DARIO_FAMILIES: Readonly<Record<string, DarioFamily>> = {
    dario: "claude",
    "dario-openai": "chatgpt",
};

const buildStaticOptions = (providerId: string): PickerOption[] =>
    listModels(providerId).map((m) => ({ id: m.id, label: m.label }));

const buildOpenRouterOptions = (
    cached: readonly {
        readonly id: string;
        readonly label: string;
        readonly contextLength: number;
    }[],
): PickerOption[] => {
    const opts: PickerOption[] = [];
    opts.push({ id: HDR_STATIC_ID, kind: "header", label: "models" });
    for (const m of listModels("openrouter")) {
        opts.push({ id: m.id, label: m.label });
    }
    opts.push({ id: HDR_FREE_ID, kind: "header", label: "free (openrouter)" });
    for (const m of cached) {
        const ctxK = Math.round(m.contextLength / 1000);
        opts.push({ id: m.id, label: `${m.label}  (${ctxK}k ctx)` });
    }
    opts.push({
        id: REFRESH_FREE_ID,
        label: "↻ refresh free models",
        description: "scan OpenRouter for tool-capable free models (~30–60s)",
    });
    return opts;
};

export const buildOllamaOptions = (tags: readonly OllamaTag[]): PickerOption[] => {
    const opts: PickerOption[] = [];
    const staticIds = new Set(listModels("ollama").map((m) => m.id));
    if (tags.length > 0) {
        opts.push({ id: HDR_OLLAMA_LOCAL_ID, kind: "header", label: "installed locally" });
        for (const t of tags) {
            opts.push({ id: t.id, label: t.label });
            staticIds.delete(t.id);
        }
    }
    const remaining = listModels("ollama").filter((m) => staticIds.has(m.id));
    if (remaining.length > 0) {
        opts.push({ id: HDR_OLLAMA_DEFAULTS_ID, kind: "header", label: "popular (pull to use)" });
        for (const m of remaining) {
            opts.push({ id: m.id, label: m.label });
        }
    }
    return opts;
};

// Same shape as Ollama's: what the proxy says it serves first, then whatever of
// the built-in list it did not mention. A discovered id the registry has never
// heard of is listed under its own name.
// dario serves some models under a dated id (`claude-haiku-4-5-20251001`) that
// the registry knows undated; both name the same model.
const sameModel = (discoveredId: string, builtinId: string): boolean =>
    discoveredId === builtinId ||
    (discoveredId.startsWith(`${builtinId}-`) &&
        /^\d{8}$/.test(discoveredId.slice(builtinId.length + 1)));

export const buildDarioOptions = (
    providerId: string,
    discovered: readonly string[] | null,
): PickerOption[] => {
    const builtin = listModels(providerId);
    // The Claude list is curated; a ChatGPT seat lists its own models per account.
    const live =
        providerId === "dario"
            ? (discovered ?? []).filter((id) => builtin.some((m) => sameModel(id, m.id)))
            : (discovered ?? []);
    if (live.length === 0) {
        return builtin.map((m) => ({ id: m.id, label: m.label }));
    }
    const opts: PickerOption[] = [
        { id: HDR_DARIO_LIVE_ID, kind: "header", label: "served by your dario" },
    ];
    for (const id of live) {
        opts.push({ id, label: builtin.find((m) => sameModel(id, m.id))?.label ?? id });
    }
    const rest = builtin.filter((m) => !live.some((id) => sameModel(id, m.id)));
    if (rest.length > 0) {
        opts.push({ id: HDR_DARIO_BUILTIN_ID, kind: "header", label: "built-in list" });
        for (const m of rest) opts.push({ id: m.id, label: m.label });
    }
    return opts;
};

const labelFor = (id: string, providerId: string): string =>
    findModel(id)?.label ??
    findFreeModelLabel(id) ??
    (providerId === LLAMA_PROVIDER_ID ? llamaModelLabel(id) : id);

const handleRefresh = async (ctx: SlashCommandContext): Promise<SlashCommandResult> => {
    ctx.addSystemMessage("Refreshing free models — testing candidates (~30–60s)…");
    const { config } = await loadConfig();
    const provCfg = config.providers["openrouter"];
    if (!provCfg) {
        return { kind: "error", message: "openrouter provider missing from config." };
    }
    const apiKey = resolveApiKey(provCfg);
    if (!apiKey) {
        return {
            kind: "error",
            message: `${provCfg.apiKeyEnv} not set; can't refresh free models.`,
        };
    }
    try {
        const result = await refreshFreeModels(apiKey, (line) => ctx.addSystemMessage(line));
        ctx.addSystemMessage(`Done. ${result.passed}/${result.tested} passed. Run /model to pick.`);
        return { kind: "ok" };
    } catch (e) {
        return { kind: "error", message: e instanceof Error ? e.message : String(e) };
    }
};

const applyChoice = async (
    nextId: string,
    ctx: SlashCommandContext,
): Promise<SlashCommandResult> => {
    if (nextId === REFRESH_FREE_ID) return handleRefresh(ctx);
    const label = labelFor(nextId, ctx.providerId);
    if (nextId === ctx.model) {
        ctx.addSystemMessage(`Already using ${label}.`);
        return { kind: "ok" };
    }
    try {
        await ctx.setModel(nextId);
        ctx.addSystemMessage(`Model → ${label}.`);
        return { kind: "ok" };
    } catch (e) {
        return { kind: "error", message: e instanceof Error ? e.message : String(e) };
    }
};

export const ModelCommand: SlashCommand = {
    name: "model",
    description: "Show or switch the model for the active provider.",
    usage: "/model [<model-id>]",
    execute: async (args: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
        const arg = args.trim();
        const isOpenRouter = ctx.providerId === "openrouter";
        const isOllama = ctx.providerId === "ollama";

        let options: PickerOption[];
        let initialId: string | undefined = ctx.model;
        if (isOpenRouter) {
            const cached = (await loadFreeModelsCache()) ?? [];
            options = buildOpenRouterOptions(cached);
            if (cached.length === 0) initialId = REFRESH_FREE_ID;
        } else if (isOllama) {
            const { config } = await loadConfig();
            const provCfg = config.providers["ollama"];
            const baseUrl = provCfg?.baseUrl ?? "http://localhost:11434";
            const apiKey = provCfg ? resolveApiKey(provCfg) : undefined;
            const headers: Record<string, string> = {};
            if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
            let tags: readonly OllamaTag[] = [];
            try {
                tags = await fetchOllamaTags(baseUrl, headers);
            } catch (e) {
                ctx.addSystemMessage(
                    `Could not reach Ollama at ${baseUrl}: ${e instanceof Error ? e.message : String(e)}. Showing defaults only.`,
                );
            }
            options = buildOllamaOptions(tags);
        } else if (ctx.providerId === LLAMA_PROVIDER_ID) {
            const s = llamaSettings(ctx.config);
            const probe = await probeLlama(s.baseUrl, s.apiKey);
            if (!probe.ok) {
                return { kind: "error", message: `${describeProbe(probe, s.keySource)}.` };
            }
            options = probe.models.map((m) => ({
                id: m.id,
                label: m.label,
                ...(m.contextSize !== undefined
                    ? { description: `${Math.round(m.contextSize / 1024)}k context` }
                    : {}),
            }));
        } else if (DARIO_FAMILIES[ctx.providerId] !== undefined) {
            const family = DARIO_FAMILIES[ctx.providerId] as DarioFamily;
            const { config } = await loadConfig();
            const provCfg = config.providers[ctx.providerId];
            const baseUrl = provCfg?.baseUrl ?? "http://localhost:3456";
            const apiKey = provCfg ? resolveApiKey(provCfg) : undefined;
            let discovered: readonly string[] | null = null;
            try {
                discovered = await fetchDarioModels(baseUrl, family, apiKey ? { apiKey } : {});
                rememberDarioModels(family, discovered);
            } catch (e) {
                ctx.addSystemMessage(
                    `Could not reach dario at ${baseUrl}: ${e instanceof Error ? e.message : String(e)}. Showing the built-in list.`,
                );
            }
            options = buildDarioOptions(ctx.providerId, discovered);
        } else {
            options = buildStaticOptions(ctx.providerId);
        }

        if (options.filter((o) => o.kind !== "header").length === 0) {
            return {
                kind: "error",
                message: `No models registered for provider "${ctx.providerId}".`,
            };
        }

        if (arg.length === 0) {
            const choice = await ctx.pick({
                title: `Switch model (${ctx.providerId})`,
                options,
                initialId,
            });
            if (!choice) return { kind: "ok" };
            return applyChoice(choice, ctx);
        }
        if (!options.some((o) => o.id === arg && o.kind !== "header")) {
            return {
                kind: "error",
                message: `Unknown model "${arg}" for ${ctx.providerId}. Run /model to pick from the list.`,
            };
        }
        return applyChoice(arg, ctx);
    },
};
