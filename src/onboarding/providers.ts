// What the welcome offers, in the order it lists them. `kind` decides the sign-in
// step: an API key, the dario proxy, or a server address.
export type WelcomeKind = "key" | "dario" | "local";

export interface WelcomeProvider {
    readonly id: string;
    readonly label: string;
    readonly description: string;
    readonly group: "Subscription" | "API key" | "On your machine";
    readonly kind: WelcomeKind;
    // Where to get a key, for the key prompt.
    readonly keyUrl?: string;
}

export const WELCOME_PROVIDERS: readonly WelcomeProvider[] = [
    {
        id: "dario",
        label: "Claude subscription",
        description: "your Claude Pro or Max plan, via dario",
        group: "Subscription",
        kind: "dario",
    },
    {
        id: "dario-openai",
        label: "ChatGPT subscription",
        description: "your ChatGPT Plus or Pro plan, via dario",
        group: "Subscription",
        kind: "dario",
    },
    {
        id: "anthropic",
        label: "Anthropic API",
        description: "Claude, paid per token",
        group: "API key",
        kind: "key",
        keyUrl: "https://console.anthropic.com/settings/keys",
    },
    {
        id: "openai",
        label: "OpenAI API",
        description: "GPT, paid per token",
        group: "API key",
        kind: "key",
        keyUrl: "https://platform.openai.com/api-keys",
    },
    {
        id: "openrouter",
        label: "OpenRouter",
        description: "one key for models from every lab, paid per token",
        group: "API key",
        kind: "key",
        keyUrl: "https://openrouter.ai/keys",
    },
    {
        id: "deepseek",
        label: "DeepSeek API",
        description: "DeepSeek's models, paid per token",
        group: "API key",
        kind: "key",
        keyUrl: "https://platform.deepseek.com/api_keys",
    },
    {
        id: "ollama",
        label: "Ollama",
        description: "models you pulled with Ollama, free",
        group: "On your machine",
        kind: "local",
    },
    {
        id: "llama",
        label: "llama-server",
        description: "llama.cpp's server, here or on another machine",
        group: "On your machine",
        kind: "local",
    },
];

export const welcomeProvider = (id: string): WelcomeProvider | undefined =>
    WELCOME_PROVIDERS.find((p) => p.id === id);
