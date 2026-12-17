import { PROVIDER_IDS } from "../providers/index.ts";
import { LLAMA_PROVIDER_ID } from "../providers/llama/index.ts";
import { LLAMA_USAGE, runLlamaSubcommand, switchToLlama } from "./llama.ts";
import type {
    PickerOption,
    SlashCommand,
    SlashCommandContext,
    SlashCommandResult,
} from "./types.ts";

const PROVIDER_LABELS: Readonly<Record<string, string>> = {
    dario: "Claude Subscription",
    "dario-openai": "ChatGPT Subscription",
    anthropic: "Anthropic API",
    openai: "OpenAI API",
    openrouter: "OpenRouter",
    deepseek: "DeepSeek",
    ollama: "Ollama",
    llama: "llama-server",
};

const PICKER_ORDER: readonly string[] = [
    "dario",
    "dario-openai",
    "anthropic",
    "openai",
    "openrouter",
];

const providerLabel = (id: string): string => PROVIDER_LABELS[id] ?? id;

const buildOptions = (): readonly PickerOption[] =>
    [...PICKER_ORDER, ...PROVIDER_IDS.filter((id) => !PICKER_ORDER.includes(id))].map((id) => ({
        id,
        label: providerLabel(id),
    }));

const applyChoice = async (next: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
    if (next === ctx.providerId) {
        ctx.addSystemMessage(`Already using ${providerLabel(next)}.`);
        return { kind: "ok" };
    }
    try {
        await ctx.setProvider(next);
        ctx.addSystemMessage(`Provider → ${providerLabel(next)}.`);
        return { kind: "ok" };
    } catch (e) {
        return { kind: "error", message: e instanceof Error ? e.message : String(e) };
    }
};

export const ProviderCommand: SlashCommand = {
    name: "provider",
    description: "Show or switch the active LLM provider.",
    usage: `/provider [openrouter|anthropic|openai|deepseek|ollama|llama|dario|dario-openai]\n${LLAMA_USAGE}`,
    execute: async (args: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
        const trimmed = args.trim();
        const [first = "", ...rest] = trimmed.split(/\s+/);
        if (first.toLowerCase() === LLAMA_PROVIDER_ID) {
            return runLlamaSubcommand(rest.join(" "), ctx);
        }
        const arg = trimmed.toLowerCase();
        if (arg.length === 0) {
            const choice = await ctx.pick({
                title: "Switch provider",
                options: buildOptions(),
                initialId: ctx.providerId,
            });
            if (!choice) return { kind: "ok" };
            if (choice === LLAMA_PROVIDER_ID) return switchToLlama(ctx);
            return applyChoice(choice, ctx);
        }
        if (!PROVIDER_IDS.includes(arg)) {
            return {
                kind: "error",
                message: `Unknown provider "${arg}". Valid: ${PROVIDER_IDS.join(", ")}.`,
            };
        }
        return applyChoice(arg, ctx);
    },
};
