import { discoveredDarioModels } from "./dario/discovery.ts";

// A ChatGPT plan lists models per account, so the pick has to come from what
// dario discovered: a model the seat does not list is refused outright. Luna is
// the smallest tier.
const CHATGPT_PREFERENCE: readonly string[] = ["gpt-6-luna", "gpt-5.6-luna"];

export const chatGptSmallModel = (discovered: readonly string[]): string | null =>
    CHATGPT_PREFERENCE.find((id) => discovered.includes(id)) ??
    discovered.find((id) => id.endsWith("-luna")) ??
    null;

export const isLocalProvider = (providerId: string): boolean =>
    providerId === "ollama" || providerId === "llama";

// The model behind every call the user never reads as a turn — titles, prompt
// suggestions, memory selection, WebFetch summaries, /goal checks — one fixed
// pick per provider, so none of them runs on the model chosen for real work.
// Local providers keep the active model, since it costs nothing. Null (a
// ChatGPT seat that lists no Luna, or none discovered yet) means there is no
// small model; the caller decides whether to skip the call or use the active
// model.
export const smallModelFor = (providerId: string, activeModel: string): string | null => {
    switch (providerId) {
        case "openrouter":
            return "deepseek/deepseek-v4-flash";
        case "deepseek":
            return "deepseek-v4-flash";
        case "anthropic":
        case "dario":
            return "claude-haiku-5-5";
        case "openai":
            return "gpt-6-luna";
        case "dario-openai":
            return chatGptSmallModel(discoveredDarioModels("chatgpt"));
        default:
            return activeModel;
    }
};
