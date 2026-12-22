import type { Config } from "../config/index.ts";
import { assemble } from "../pipeline/assemble.ts";
import { chainTools } from "../pipeline/chainTools.ts";
import { streamFromProvider } from "../pipeline/dispatch.ts";
import { resolveProviderOptions } from "../pipeline/routing.ts";
import type { SessionState } from "../pipeline/state.ts";
import type { Message, Provider } from "../providers/index.ts";
import { getSkillScope } from "../skills/scope.ts";
import { appendUsageRecord } from "../storage/index.ts";

const FRAMING =
    "[Side question. Answer it directly from the conversation above, in text: a tool " +
    "call made here is not run. If work was under way above, it carries on by itself; do not " +
    "continue it here. Neither this question nor your answer is kept — the conversation " +
    "continues as if this exchange never happened, so do not reference it later.]";

const STILL_RUNNING = "[This call is still running; it has no result yet.]";

export interface AsideInput {
    readonly state: SessionState;
    readonly provider: Provider;
    readonly config: Config;
    readonly question: string;
    readonly signal?: AbortSignal;
    onDelta(text: string): void;
}

// Asked while a turn runs, the conversation can end on tool calls that have no
// result yet, and the APIs refuse a request with an unanswered call.
const answerRunningCalls = (messages: readonly Message[]): Message[] => {
    const at = messages.findLastIndex((m) => m.role === "assistant");
    const answered = new Set(messages.slice(at + 1).map((m) => m.tool_call_id));
    const open = (messages[at]?.tool_calls ?? []).filter((call) => !answered.has(call.id));
    return [
        ...messages,
        ...open.map(
            (call): Message => ({ role: "tool", tool_call_id: call.id, content: STILL_RUNNING }),
        ),
    ];
};

// One off-the-record model call: the assembled context plus a question that is
// never written to state.history or the session JSONL, so neither the next turn
// nor a resume ever sees it. It carries the chain's own tools and options, so it
// reads the chain's prompt cache instead of writing the conversation again.
export const runAside = async (input: AsideInput): Promise<string> => {
    const { state, provider, config, question } = input;
    const model =
        getSkillScope(state.sessionId)?.model ?? state.activeModel ?? config.defaultModel.model;
    const base = await assemble({ state, model, providerId: provider.id });

    const stream = streamFromProvider(
        provider,
        {
            model,
            messages: [
                ...answerRunningCalls(base),
                { role: "user", content: `${FRAMING}\n\n${question}` },
            ],
            tools: chainTools(state, config, provider, model),
            ...(input.signal ? { signal: input.signal } : {}),
            ...(config.compact?.defaultMaxTokens !== undefined
                ? { maxTokens: config.compact.defaultMaxTokens }
                : {}),
            providerOptions: resolveProviderOptions(config, state, model),
            cacheKey: state.projectId,
        },
        async ({ provider: servedBy, model: servedModel, usage }) => {
            await appendUsageRecord({
                sessionId: state.sessionId,
                projectId: state.projectId,
                provider: servedBy,
                model: servedModel,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                ...(usage.cacheReadTokens !== undefined
                    ? { cacheReadTokens: usage.cacheReadTokens }
                    : {}),
                ...(usage.cacheCreationTokens !== undefined
                    ? { cacheCreationTokens: usage.cacheCreationTokens }
                    : {}),
                ...(usage.costUsd !== undefined ? { costUsd: usage.costUsd } : {}),
                callKind: "turn",
            }).catch(() => {});
        },
    );

    for (;;) {
        const next = await stream.next();
        if (!next.done) {
            if (next.value.type === "model.text") input.onDelta(next.value.delta);
            continue;
        }
        const { text, error } = next.value;
        if (error) throw new Error(error.message);
        if (text.trim().length === 0) throw new Error("the model gave no answer");
        return text.trim();
    }
};
