import { discoveredDarioModels } from "../providers/dario/discovery.ts";
import { chatGptTitleModel } from "../storage/title.ts";

// The model behind the ghost-text prediction, one fixed pick per provider: a
// one-line guess nobody asked for must never run on the model the user chose
// for real work. Local providers keep the active model, since it costs
// nothing. Null (a ChatGPT seat that lists no Luna, or none discovered yet)
// means no suggestion rather than a flagship's plan quota.
export const suggestionModelFor = (providerId: string, activeModel: string): string | null => {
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
            return chatGptTitleModel(discoveredDarioModels("chatgpt"));
        default:
            return activeModel;
    }
};
