import type { Config } from "../config/index.ts";
import { buildAnthropicFromConfig, MissingAnthropicKeyError } from "./anthropic/index.ts";
import { buildDarioOpenAIFromConfig } from "./dario/chatgpt.ts";
import { buildDarioFromConfig } from "./dario/index.ts";
import { buildDeepSeekFromConfig, MissingDeepSeekKeyError } from "./deepseek/index.ts";
import { buildLlamaFromConfig } from "./llama/index.ts";
import { buildOllamaFromConfig } from "./ollama/index.ts";
import { buildOpenAIFromConfig, MissingOpenAIKeyError } from "./openai/index.ts";
import { buildOpenRouterFromConfig, MissingApiKeyError } from "./openrouter/index.ts";
import { withoutImages } from "../images/messages.ts";
import type { Message, Provider } from "./types.ts";

export type {
    Citation,
    Message,
    Provider,
    ProviderCapabilities,
    ProviderError,
    ProviderErrorKind,
    ProviderEvent,
    ProviderInput,
    ProviderUsage,
    ReasoningDetail,
    ReasoningFormat,
    Role,
    StopReason,
    ToolCallRequest,
    ToolDefinition,
} from "./types.ts";
export { MissingApiKeyError } from "./openrouter/index.ts";
export { MissingAnthropicKeyError } from "./anthropic/index.ts";
export { MissingOpenAIKeyError } from "./openai/index.ts";
export { MissingDeepSeekKeyError } from "./deepseek/index.ts";
export {
    defaultModelFor,
    findModel,
    findModelLabel,
    listModels,
    type ModelInfo,
} from "./models.ts";
export {
    type InternalCallKind,
    type InternalCallTarget,
    resolveInternalCall,
    type ResolveInternalCallInput,
} from "./internalCall.ts";
export { chatGptSmallModel, isLocalProvider, smallModelFor } from "./smallModel.ts";
export {
    type KeyPromptPayload,
    resolveApiKey,
    setProviderApiKey,
    tryBuildProvider,
    type TryBuildArgs,
    type TryBuildResult,
} from "./build.ts";

const builders: Record<string, (config: Config) => Provider> = {
    openrouter: buildOpenRouterFromConfig,
    anthropic: buildAnthropicFromConfig,
    openai: buildOpenAIFromConfig,
    deepseek: buildDeepSeekFromConfig,
    ollama: buildOllamaFromConfig,
    llama: buildLlamaFromConfig,
    dario: buildDarioFromConfig,
    "dario-openai": buildDarioOpenAIFromConfig,
};

export const PROVIDER_IDS: readonly string[] = [
    "openrouter",
    "anthropic",
    "openai",
    "deepseek",
    "ollama",
    "llama",
    "dario",
    "dario-openai",
];

// Surfaced for command-layer error handling: the missing-key error types
// that callers typically catch. Adding a provider here means catching its
// missing-key variant separately.
export const isMissingKeyError = (
    err: unknown,
): err is
    | MissingApiKeyError
    | MissingAnthropicKeyError
    | MissingOpenAIKeyError
    | MissingDeepSeekKeyError =>
    err instanceof MissingApiKeyError ||
    err instanceof MissingAnthropicKeyError ||
    err instanceof MissingOpenAIKeyError ||
    err instanceof MissingDeepSeekKeyError;

// Every provider is built here, internal calls and fallbacks included, so this
// is the one place images have to be kept from an adapter that would silently
// drop them.
const withImageNotes = (provider: Provider): Provider => {
    if (provider.capabilities.vision) return provider;
    return {
        ...provider,
        stream: (input) => provider.stream({ ...input, messages: withoutImages(input.messages) }),
        ...(provider.countTokens
            ? {
                  countTokens: (m: readonly Message[]) =>
                      provider.countTokens?.(withoutImages(m)) ?? Promise.resolve(0),
              }
            : {}),
        getContextSize: (model) => provider.getContextSize(model),
    };
};

export const getProvider = (config: Config, id?: string): Provider => {
    const providerId = id ?? config.defaultProvider;
    const builder = builders[providerId];
    if (!builder) {
        throw new Error(`unknown provider: ${providerId}`);
    }
    return withImageNotes(builder(config));
};
