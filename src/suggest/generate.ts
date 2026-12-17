import { smallModelFor } from "../providers/smallModel.ts";
import type { Provider } from "../providers/types.ts";
import { appendUsageRecord } from "../storage/usage.ts";
import {
    MAX_SUGGESTION_TOKENS,
    buildSuggestionMessages,
    sanitizeSuggestion,
} from "./suggestion.ts";

export interface GenerateSuggestionInput {
    readonly activeProvider: Provider;
    readonly activeModel: string;
    readonly lastUserPrompt: string;
    readonly lastAssistantText: string;
    readonly sessionId: string;
    readonly projectId: string;
    readonly signal?: AbortSignal;
}

// Never throws: a suggestion that fails to generate is a suggestion that never
// appears, and nothing about that is worth showing the user.
export const generateSuggestion = async (
    input: GenerateSuggestionInput,
): Promise<string | null> => {
    const provider = input.activeProvider;
    const model = smallModelFor(provider.id, input.activeModel);
    if (model === null) return null;
    let collected = "";
    let errored = false;
    try {
        const stream = provider.stream({
            model,
            messages: buildSuggestionMessages(input.lastUserPrompt, input.lastAssistantText),
            temperature: 0,
            maxTokens: MAX_SUGGESTION_TOKENS,
            signal: input.signal,
            stream: false,
            providerOptions: { reasoning: false },
        });
        for await (const evt of stream) {
            if (evt.type === "text.delta") collected += evt.text;
            else if (evt.type === "usage") {
                try {
                    await appendUsageRecord({
                        sessionId: input.sessionId,
                        projectId: input.projectId,
                        provider: provider.id,
                        model,
                        inputTokens: evt.usage.inputTokens,
                        outputTokens: evt.usage.outputTokens,
                        ...(evt.usage.cacheReadTokens !== undefined
                            ? { cacheReadTokens: evt.usage.cacheReadTokens }
                            : {}),
                        ...(evt.usage.cacheCreationTokens !== undefined
                            ? { cacheCreationTokens: evt.usage.cacheCreationTokens }
                            : {}),
                        ...(evt.usage.costUsd !== undefined ? { costUsd: evt.usage.costUsd } : {}),
                        callKind: "suggestion",
                    });
                } catch {
                    // best-effort
                }
            } else if (evt.type === "stop" && evt.error) errored = true;
        }
    } catch {
        return null;
    }
    return errored ? null : sanitizeSuggestion(collected);
};
