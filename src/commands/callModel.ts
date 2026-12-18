import type { Config } from "../config/index.ts";
import type { Message, Provider } from "../providers/index.ts";
import { appendUsageRecord, type UsageCallKind } from "../storage/usage.ts";

export interface CallModelInput {
    readonly provider: Provider;
    readonly config: Config;
    readonly model: string;
    readonly sessionId: string;
    readonly projectId: string;
    readonly messages: readonly Message[];
    readonly callKind: UsageCallKind;
}

export const callModel = async (input: CallModelInput): Promise<string> => {
    const { provider, config, model } = input;
    let text = "";
    for await (const evt of provider.stream({
        model,
        messages: [...input.messages],
        providerOptions: {
            providerOrder: config.defaultModel.providerOrder,
            allowFallbacks: config.defaultModel.allowFallbacks,
            providerSort: config.defaultModel.providerSort,
        },
    })) {
        if (evt.type === "text.delta") text += evt.text;
        else if (evt.type === "usage") {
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
                callKind: input.callKind,
            }).catch(() => {});
        } else if (evt.type === "stop") {
            if (evt.error) throw new Error(evt.error.message);
            break;
        }
    }
    return text.trim();
};
