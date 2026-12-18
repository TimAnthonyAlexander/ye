import { smallModelFor } from "../providers/smallModel.ts";
import type { Message, Provider } from "../providers/types.ts";
import { appendUsageRecord } from "../storage/usage.ts";

export interface Spoken {
    // ISO 639-1, as the speech model takes it.
    readonly lang: string;
    readonly text: string;
}

const MAX_REPLY_CHARS = 12_000;
const MAX_TOKENS = 300;
const FALLBACK_CHARS = 400;

const SYSTEM = [
    "You turn a coding assistant's chat reply into what it would say out loud to the user, who is listening and not reading.",
    "Write one to three short spoken sentences in the reply's own language. Keep its point: what was done or found, and anything the user has to decide or answer.",
    "No code, file paths, URLs, symbols, markdown or lists. Say numbers as a person would. Name a file only by its plain name, and only when it matters.",
    "Answer with the language's two-letter ISO 639-1 code alone on the first line, then the sentences. Nothing else.",
].join("\n");

export const spokenMessages = (reply: string): Message[] => [
    { role: "system", content: SYSTEM },
    {
        role: "user",
        content: `Rewrite this reply for speaking.\n<reply>\n${reply.slice(0, MAX_REPLY_CHARS).replaceAll("</reply>", "")}\n</reply>`,
    },
];

export const parseSpoken = (raw: string): Spoken | null => {
    const lines = raw.trim().split("\n");
    const code = (lines[0] ?? "").trim().toLowerCase();
    if (!/^[a-z]{2}$/.test(code)) return null;
    const text = lines.slice(1).join(" ").replace(/\s+/g, " ").trim();
    return text.length > 0 ? { lang: code, text } : null;
};

// Without a small model to rewrite it: the reply's first sentences with the
// markdown taken out, read as English.
export const plainSpoken = (reply: string): Spoken => {
    const prose = reply
        .replace(/```[\s\S]*?```/g, " ")
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("|"))
        .join(" ")
        .replace(/`[^`]*`/g, " ")
        .replace(/\*\*|__|[#>*_]/g, "")
        .replace(/https?:\/\/\S+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (prose.length <= FALLBACK_CHARS) return { lang: "en", text: prose };
    const cut = prose.slice(0, FALLBACK_CHARS);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
    return { lang: "en", text: end > 0 ? cut.slice(0, end + 1) : cut };
};

export interface SpokenReplyInput {
    readonly reply: string;
    readonly provider: Provider;
    readonly activeModel: string;
    readonly sessionId: string;
    readonly projectId: string;
}

// Never throws: a rewrite that fails is read out plain instead.
export const spokenReply = async (input: SpokenReplyInput): Promise<Spoken> => {
    const { provider } = input;
    const model = smallModelFor(provider.id, input.activeModel);
    if (model === null) return plainSpoken(input.reply);
    let collected = "";
    try {
        const stream = provider.stream({
            model,
            messages: spokenMessages(input.reply),
            temperature: 0,
            maxTokens: MAX_TOKENS,
            stream: false,
            providerOptions: { reasoning: false },
        });
        for await (const evt of stream) {
            if (evt.type === "text.delta") collected += evt.text;
            else if (evt.type === "stop" && evt.error) return plainSpoken(input.reply);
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
                    callKind: "speech",
                }).catch(() => {});
            }
        }
    } catch {
        return plainSpoken(input.reply);
    }
    return parseSpoken(collected) ?? plainSpoken(input.reply);
};
