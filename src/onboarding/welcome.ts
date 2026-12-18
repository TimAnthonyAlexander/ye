import { buildDarioOptions, buildOllamaOptions, DARIO_FAMILIES } from "../commands/model.ts";
import type { OutputSink, PickerOption, PickerPayload } from "../commands/types.ts";
import type { Config } from "../config/index.ts";
import type { ConfigEdit } from "../config/edit.ts";
import { ensureDarioReady, type DarioReady, type DarioSurface } from "../dario/setup.ts";
import { resolveApiKey } from "../providers/apiKey.ts";
import { fetchDarioModels, rememberDarioModels } from "../providers/dario/discovery.ts";
import { getProvider, isMissingKeyError } from "../providers/index.ts";
import { probeLlama, type LlamaProbe } from "../providers/llama/models.ts";
import { defaultModelFor, listModels } from "../providers/models.ts";
import { fetchOllamaTags, type OllamaTag } from "../providers/ollama/models.ts";
import { parseLlamaUrl } from "../commands/llama.ts";
import { checkApiKey, type KeyCheck } from "./checkKey.ts";
import { WELCOME_PROVIDERS, welcomeProvider, type WelcomeProvider } from "./providers.ts";

// A launch whose default provider has no key: a fresh install, or a key gone
// from the environment. Anything else wrong with the config is for the normal
// boot to report.
export const needsWelcome = (cfg: Config): boolean => {
    try {
        getProvider(cfg, cfg.defaultProvider);
        return false;
    } catch (e) {
        if (isMissingKeyError(e)) return true;
        throw e;
    }
};

export interface WelcomeSurface {
    // The welcome's own lists, one line a row.
    pick(payload: PickerPayload): Promise<string | null>;
    // dario's questions, whose descriptions need their full width.
    pickDetailed(payload: PickerPayload): Promise<string | null>;
    askSecret(title: string, description: string): Promise<string | null>;
    askText(title: string, description: string, initial?: string): Promise<string | null>;
    // The steps of the chosen path and which one is open, for the screen.
    steps(labels: readonly string[], current: number): void;
    // A line under the prompt: a check that failed, or how far dario got.
    say(text: string, tone?: "plain" | "error"): void;
    clearLines(): void;
    streamOutput(): OutputSink;
    suspendTty<T>(fn: () => T): T;
}

export interface WelcomeDeps {
    readonly checkKey?: (providerId: string, baseUrl: string, key: string) => Promise<KeyCheck>;
    readonly ensureDario?: (
        surface: DarioSurface,
        baseUrl: string,
        plan: "claude" | "chatgpt",
    ) => Promise<DarioReady>;
    readonly darioModels?: (baseUrl: string, providerId: string) => Promise<readonly string[]>;
    readonly ollamaTags?: (baseUrl: string) => Promise<readonly OllamaTag[]>;
    readonly probeLlama?: (baseUrl: string, apiKey: string | undefined) => Promise<LlamaProbe>;
}

export interface WelcomeResult {
    readonly providerId: string;
    readonly model: string;
    // Everything chosen, for the raw config file.
    readonly edits: readonly ConfigEdit[];
}

const OLLAMA_TIMEOUT_MS = 5_000;

const defaults: Required<WelcomeDeps> = {
    checkKey: (providerId, baseUrl, key) => checkApiKey(providerId, baseUrl, key),
    ensureDario: (surface, baseUrl, plan) => ensureDarioReady(surface, undefined, baseUrl, plan),
    darioModels: async (baseUrl, providerId) => {
        const family = DARIO_FAMILIES[providerId]!;
        const apiKey = process.env["DARIO_API_KEY"];
        const ids = await fetchDarioModels(baseUrl, family, apiKey ? { apiKey } : {});
        rememberDarioModels(family, ids);
        return ids;
    },
    ollamaTags: (baseUrl) => fetchOllamaTags(baseUrl, {}, AbortSignal.timeout(OLLAMA_TIMEOUT_MS)),
    probeLlama: (baseUrl, apiKey) => probeLlama(baseUrl, apiKey),
};

const providerOptions = (): PickerOption[] => {
    const out: PickerOption[] = [];
    let group = "";
    for (const p of WELCOME_PROVIDERS) {
        if (p.group !== group) {
            group = p.group;
            out.push({ id: `__group_${group}`, kind: "header", label: group });
        }
        out.push({ id: p.id, label: p.label, description: p.description });
    }
    return out;
};

const STEPS = {
    key: ["Provider", "Model", "API key"],
    dario: ["Provider", "Sign in", "Model"],
    local: ["Provider", "Server", "Model"],
} as const;

// The provider block is written whole: validate.ts refuses one without its
// baseUrl and apiKeyEnv, and a block missing from the file is merged in from
// the defaults only at load.
const blockEdits = (cfg: Config, id: string, extra: Record<string, string>): ConfigEdit[] => {
    const block = cfg.providers[id]!;
    return [
        { path: `providers.${id}.baseUrl`, value: extra["baseUrl"] ?? block.baseUrl },
        { path: `providers.${id}.apiKeyEnv`, value: block.apiKeyEnv },
        ...(extra["apiKey"] !== undefined
            ? [{ path: `providers.${id}.apiKey`, value: extra["apiKey"] }]
            : []),
    ];
};

const result = (
    cfg: Config,
    providerId: string,
    model: string,
    extra: Record<string, string> = {},
): WelcomeResult => ({
    providerId,
    model,
    edits: [
        { path: "defaultProvider", value: providerId },
        { path: "defaultModel.provider", value: providerId },
        { path: "defaultModel.model", value: model },
        ...blockEdits(cfg, providerId, extra),
    ],
});

// The recommended model starts selected where the list has it, the first one
// otherwise: dario lists what it serves in its own order.
const initialModel = (providerId: string, options: readonly PickerOption[]): string | undefined => {
    const items = options.filter((o) => o.kind !== "header");
    const recommended = defaultModelFor(providerId)?.id;
    return items.find((o) => o.id === recommended)?.id ?? items[0]?.id;
};

const pickModel = (
    surface: WelcomeSurface,
    p: WelcomeProvider,
    options: readonly PickerOption[],
): Promise<string | null> => {
    const initialId = initialModel(p.id, options);
    return surface.pick({
        title: `Which ${p.label} model?`,
        options,
        ...(initialId !== undefined ? { initialId } : {}),
    });
};

const staticOptions = (providerId: string): PickerOption[] =>
    listModels(providerId).map((m) => ({ id: m.id, label: m.label }));

// API providers: model, then the key, checked before it is kept. A key already
// in the environment is checked too, and asked for only when it fails.
const keyPath = async (
    surface: WelcomeSurface,
    cfg: Config,
    p: WelcomeProvider,
    deps: Required<WelcomeDeps>,
): Promise<WelcomeResult | null> => {
    const block = cfg.providers[p.id]!;
    for (;;) {
        surface.steps(STEPS.key, 1);
        const model = await pickModel(surface, p, staticOptions(p.id));
        if (model === null) return null;
        surface.steps(STEPS.key, 2);
        let problem: string | null = null;
        const fromEnv = resolveApiKey(block);
        if (fromEnv !== undefined) {
            surface.say(`Checking the key in $${block.apiKeyEnv}…`);
            const check = await deps.checkKey(p.id, block.baseUrl, fromEnv);
            surface.clearLines();
            if (check.ok) return result(cfg, p.id, model);
            problem = `$${block.apiKeyEnv}: ${check.message}`;
        }
        for (;;) {
            if (problem !== null) surface.say(problem, "error");
            const key = await surface.askSecret(
                `${p.label} key`,
                `Create one at ${p.keyUrl} and paste it here. It is saved to ~/.ye/config.json, readable only by you.`,
            );
            surface.clearLines();
            if (key === null) break;
            surface.say("Checking the key…");
            const check = await deps.checkKey(p.id, block.baseUrl, key.trim());
            surface.clearLines();
            if (check.ok) return result(cfg, p.id, model, { apiKey: key.trim() });
            problem = check.message;
        }
    }
};

// Subscriptions: dario first, since the plan decides which models exist (a
// ChatGPT seat lists its own), then the model.
const darioPath = async (
    surface: WelcomeSurface,
    cfg: Config,
    p: WelcomeProvider,
    deps: Required<WelcomeDeps>,
): Promise<WelcomeResult | null> => {
    const baseUrl = cfg.providers[p.id]!.baseUrl;
    surface.steps(STEPS.dario, 1);
    const ready = await deps.ensureDario(
        {
            pick: surface.pickDetailed,
            addSystemMessage: (text) => surface.say(text),
            streamOutput: surface.streamOutput,
            suspendTty: surface.suspendTty,
        },
        baseUrl,
        p.id === "dario" ? "claude" : "chatgpt",
    );
    if (!ready.ok) {
        surface.say(ready.error ?? "dario setup did not finish.", "error");
        return null;
    }
    let discovered: readonly string[] | null = null;
    try {
        discovered = await deps.darioModels(baseUrl, p.id);
    } catch {
        // The built-in list stands in until the proxy answers.
    }
    surface.clearLines();
    if (ready.note) surface.say(ready.note);
    surface.steps(STEPS.dario, 2);
    const model = await pickModel(surface, p, buildDarioOptions(p.id, discovered));
    surface.clearLines();
    return model === null ? null : result(cfg, p.id, model);
};

// Ollama and llama-server: the address first, since the models come from it.
const localPath = async (
    surface: WelcomeSurface,
    cfg: Config,
    p: WelcomeProvider,
    deps: Required<WelcomeDeps>,
): Promise<WelcomeResult | null> => {
    const block = cfg.providers[p.id]!;
    let address = block.baseUrl;
    let apiKey = resolveApiKey(block);
    for (;;) {
        surface.steps(STEPS.local, 1);
        const typed = await surface.askText(
            `${p.label} address`,
            p.id === "ollama"
                ? "Where Ollama listens. Start it with `ollama serve` if it is not running."
                : "Where llama-server listens, on this machine or another one.",
            address,
        );
        surface.clearLines();
        if (typed === null) return null;
        const url = parseLlamaUrl(typed);
        if (url === null) {
            surface.say(`"${typed}" is not an address. Try http://localhost:8080.`, "error");
            continue;
        }
        address = url;
        surface.say(`Checking ${address}…`);

        let options: PickerOption[];
        let keyToSave: string | undefined;
        if (p.id === "ollama") {
            let tags: readonly OllamaTag[];
            try {
                tags = await deps.ollamaTags(address);
            } catch (e) {
                surface.clearLines();
                surface.say(
                    `Ollama did not answer at ${address}: ${e instanceof Error ? e.message : String(e)}`,
                    "error",
                );
                continue;
            }
            surface.clearLines();
            if (tags.length === 0) {
                surface.say(
                    "Ollama is running but has no models yet. Pull one first, for example `ollama pull qwen3.8:27b`.",
                );
            }
            options = buildOllamaOptions(tags);
        } else {
            let probe = await deps.probeLlama(address, apiKey);
            surface.clearLines();
            if (!probe.ok && probe.reason === "auth") {
                const key = await surface.askSecret(
                    "llama-server key",
                    `${probe.message}. Paste the key the server was started with (--api-key).`,
                );
                if (key === null) continue;
                apiKey = key.trim();
                surface.say(`Checking ${address}…`);
                probe = await deps.probeLlama(address, apiKey);
                surface.clearLines();
                keyToSave = apiKey;
            }
            if (!probe.ok) {
                surface.say(probe.message, "error");
                continue;
            }
            if (probe.models.length === 0) {
                surface.say("llama-server answered, but serves no model.", "error");
                continue;
            }
            options = probe.models.map((m) => ({
                id: m.id,
                label: m.label,
                ...(m.contextSize !== undefined
                    ? { description: `${Math.round(m.contextSize / 1024)}k context` }
                    : {}),
            }));
        }

        surface.steps(STEPS.local, 2);
        const model = await pickModel(surface, p, options);
        surface.clearLines();
        if (model === null) continue;
        return result(cfg, p.id, model, {
            baseUrl: address,
            ...(keyToSave !== undefined ? { apiKey: keyToSave } : {}),
        });
    }
};

// Provider, then its own steps. Esc on a later step goes back one; Esc on the
// provider list returns null, and Ye quits.
export const runWelcome = async (
    surface: WelcomeSurface,
    cfg: Config,
    overrides: WelcomeDeps = {},
): Promise<WelcomeResult | null> => {
    const deps: Required<WelcomeDeps> = { ...defaults, ...overrides };
    let last: string | undefined;
    for (;;) {
        surface.steps(["Provider"], 0);
        const id = await surface.pick({
            title: "Where should Ye's model run?",
            options: providerOptions(),
            ...(last !== undefined ? { initialId: last } : {}),
        });
        surface.clearLines();
        if (id === null) return null;
        last = id;
        const p = welcomeProvider(id)!;
        const done =
            p.kind === "key"
                ? await keyPath(surface, cfg, p, deps)
                : p.kind === "dario"
                  ? await darioPath(surface, cfg, p, deps)
                  : await localPath(surface, cfg, p, deps);
        if (done !== null) return done;
    }
};
