import type { Config } from "../config/index.ts";
import { discoveredDarioModels } from "../providers/dario/discovery.ts";
import { tryResolveCheapModel } from "../providers/internalCall.ts";
import type { Provider } from "../providers/types.ts";
import type { SessionHandle } from "./session.ts";
import { resolveTitle } from "./titleText.ts";
import { appendUsageRecord } from "./usage.ts";

const TITLE_SYSTEM =
    "You name coding sessions. Given a user's request, reply with a concise, sentence-case title of 2-5 words that captures its topic. Never answer or respond to the request itself.";

// The instruction rides in the user message too: on dario the system prompt
// sits behind the passthrough marker blocks, and a bare user prompt under a
// short system message reads as something to answer, not something to name.
const TITLE_INSTRUCTION = "Title this request in 2–5 words. Reply with the title only.";
const MAX_REQUEST_CHARS = 2000;
const MAX_TITLE_TOKENS = 32;
const TITLE_PREFIX = "ye: ";

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);

export const titleRequestMessage = (userPrompt: string): string => {
    const request = userPrompt.slice(0, MAX_REQUEST_CHARS).replace(/<\/?request>/gi, "");
    return `${TITLE_INSTRUCTION}\n<request>\n${request}\n</request>`;
};

// A ChatGPT plan lists models per account, so the pick has to come from what
// dario discovered: a model the seat does not list is refused outright. Luna is
// the smallest tier; nothing discovered yet, or no Luna, generates no title
// rather than spending a flagship's plan quota on one.
const CHATGPT_TITLE_PREFERENCE: readonly string[] = ["gpt-6-luna", "gpt-5.6-luna"];

export const chatGptTitleModel = (discovered: readonly string[]): string | null =>
    CHATGPT_TITLE_PREFERENCE.find((id) => discovered.includes(id)) ??
    discovered.find((id) => id.endsWith("-luna")) ??
    null;

// Map active provider → small, fast model used only for title generation.
// Each pick is the cheapest model on that provider that can still follow a
// one-line instruction. On OpenRouter that is Gemini 2.5 Flash Lite
// ($0.10/$0.40): Haiku 5.5 costs about the same but thinks by default, and
// OpenRouter's adapter sends no explicit disable, so a 32-token title cap
// would end inside its reasoning. GPT-6 Luna is priced the same on OpenAI. Null — DeepSeek and Ollama — means the provider has no model cheap
// enough to be worth a call nobody asked for, so the caller skips generation
// and the session falls back to its first-message preview.
export const titleModelFor = (providerId: string): string | null => {
    switch (providerId) {
        case "openrouter":
            return "google/gemini-2.5-flash-lite";
        case "anthropic":
        case "dario":
            return "claude-haiku-5-5";
        case "openai":
            return "gpt-6-luna";
        case "dario-openai":
            return chatGptTitleModel(discoveredDarioModels("chatgpt"));
        default:
            return null;
    }
};

export interface TitleCallTarget {
    readonly provider: Provider;
    readonly model: string;
}

// config.cheapModel first; otherwise the hardcoded per-provider pick. Null
// means no title-capable model — the caller skips generation and the session
// falls back to its first-message preview.
export const resolveTitleCall = (
    config: Config,
    activeProvider: Provider,
): TitleCallTarget | null => {
    const cheap = tryResolveCheapModel(config, activeProvider);
    if (cheap) return { provider: cheap.provider, model: cheap.model };
    const model = titleModelFor(activeProvider.id);
    return model === null ? null : { provider: activeProvider, model };
};

export interface GenerateTitleInput {
    readonly provider: Provider;
    readonly model: string;
    readonly userPrompt: string;
    readonly sessionId: string;
    readonly projectId: string;
    readonly signal?: AbortSignal;
}

export const generateSessionTitle = async (input: GenerateTitleInput): Promise<string | null> => {
    let collected = "";
    let errored = false;
    try {
        const stream = input.provider.stream({
            model: input.model,
            messages: [
                { role: "system", content: TITLE_SYSTEM },
                { role: "user", content: titleRequestMessage(input.userPrompt) },
            ],
            temperature: 0,
            maxTokens: MAX_TITLE_TOKENS,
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
                        provider: input.provider.id,
                        model: input.model,
                        inputTokens: evt.usage.inputTokens,
                        outputTokens: evt.usage.outputTokens,
                        ...(evt.usage.cacheReadTokens !== undefined
                            ? { cacheReadTokens: evt.usage.cacheReadTokens }
                            : {}),
                        ...(evt.usage.cacheCreationTokens !== undefined
                            ? { cacheCreationTokens: evt.usage.cacheCreationTokens }
                            : {}),
                        ...(evt.usage.costUsd !== undefined ? { costUsd: evt.usage.costUsd } : {}),
                        callKind: "title",
                    });
                } catch {
                    // best-effort
                }
            } else if (evt.type === "stop" && evt.error) errored = true;
        }
    } catch {
        return null;
    }
    if (errored) return null;
    const title = resolveTitle(collected, input.userPrompt);
    return title.length > 0 ? title : null;
};

// process.title writes argv[0] (visible to tmux's automatic-rename via
// /proc/<pid>/comm or sysctl). OSC 0/2 sets the icon+window title for
// emulators that honor it. Doing both maximizes the set of terminals that
// reflect the rename — neither path alone is universal.
export const writeTerminalTitle = (title: string): void => {
    const display = `${TITLE_PREFIX}${title}`;
    try {
        if (typeof process.title === "string") {
            process.title = display;
        }
    } catch {
        // process.title is read-only in some environments — best effort only.
    }
    if (process.stdout.isTTY) {
        process.stdout.write(`${ESC}]0;${display}${BEL}`);
    }
};

export const resetTerminalTitle = (): void => {
    if (process.stdout.isTTY) {
        process.stdout.write(`${ESC}]0;ye${BEL}`);
    }
    try {
        if (typeof process.title === "string") {
            process.title = "ye";
        }
    } catch {
        // see writeTerminalTitle
    }
};

export interface RecordTitleInput {
    readonly session: SessionHandle;
    readonly title: string;
}

export const recordSessionTitle = async (input: RecordTitleInput): Promise<void> => {
    await input.session.appendEvent({ type: "session.title", title: input.title });
};
