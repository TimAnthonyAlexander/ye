import { imageCaption, readImageBase64 } from "../../images/messages.ts";
import type { ImageRef } from "../../images/types.ts";
import type { Message, ProviderInput, ReasoningDetail, ToolDefinition } from "../types.ts";
import {
    type ClaudeEffort,
    clampEffort,
    isClaudeEffort,
    rejectsSampling,
    supportsServerFallback,
    thinkingSpecFor,
} from "./models.ts";
import { ANTHROPIC_REASONING_FORMAT, prefixHashes } from "./prefix.ts";

interface AnthropicTextBlock {
    type: "text";
    text: string;
    cache_control?: { type: "ephemeral" };
}

interface AnthropicToolUseBlock {
    type: "tool_use";
    id: string;
    name: string;
    input: unknown;
}

interface AnthropicImageBlock {
    type: "image";
    source: { type: "base64"; media_type: string; data: string };
}

interface AnthropicToolResultBlock {
    type: "tool_result";
    tool_use_id: string;
    content: string | (AnthropicTextBlock | AnthropicImageBlock)[];
    cache_control?: { type: "ephemeral" };
}

interface AnthropicThinkingBlock {
    type: "thinking";
    thinking: string;
    signature: string;
}

interface AnthropicRedactedThinkingBlock {
    type: "redacted_thinking";
    data: string;
}

type AnthropicContentBlock =
    | AnthropicTextBlock
    | AnthropicImageBlock
    | AnthropicToolUseBlock
    | AnthropicToolResultBlock
    | AnthropicThinkingBlock
    | AnthropicRedactedThinkingBlock;

interface AnthropicMessage {
    role: "user" | "assistant";
    content: AnthropicContentBlock[];
}

interface AnthropicSystemBlock {
    type: "text";
    text: string;
    cache_control?: { type: "ephemeral" };
}

interface AnthropicTool {
    name: string;
    description: string;
    input_schema: object;
    cache_control?: { type: "ephemeral" };
}

// Server-side built-in tool entry. Anthropic types these by `type` and a few
// optional config fields; we forward the object verbatim so callers can pass
// any of `web_search_20250305`, `code_execution_*`, etc., without us having to
// model each variant. Validation is deferred to the API.
type AnthropicBuiltinTool = Readonly<Record<string, unknown>> & { readonly type: string };

export interface AnthropicRequestBody {
    model: string;
    messages: AnthropicMessage[];
    max_tokens: number;
    stream: boolean;
    system?: AnthropicSystemBlock[];
    tools?: (AnthropicTool | AnthropicBuiltinTool)[];
    temperature?: number;
    thinking?: AnthropicThinking;
    output_config?: { effort: ClaudeEffort };
    fallbacks?: "default";
}

type AnthropicThinking =
    | { type: "adaptive"; display?: "summarized" }
    | { type: "disabled" }
    | { type: "between_tools" };

export interface BuildOptions {
    // Server-side refusal fallbacks. Only the Claude API serves them; dario's
    // OAuth path has never been exercised with the beta, so it stays off there.
    readonly serverFallbacks?: boolean;
}

export const SERVER_FALLBACK_BETA = "server-side-fallback-2026-07-01";

const DEFAULT_MAX_TOKENS = 4096;

// The main chain's effort when the config names none. Opus 5.5 and Haiku 5.5
// default to medium server-side, the rest to high, so it is always sent to make
// every model run at the same level. xhigh is the coding sweet spot on Opus
// 4.7/4.8, Sonnet 5 and Fable 5 but spends noticeably more; it is one config
// key away (`defaultModel.effort`).
const DEFAULT_EFFORT: ClaudeEffort = "high";

// Adaptive thinking spends from max_tokens. Internal calls ask for a few dozen
// tokens (a title, a one-line suggestion), and on a model whose thinking cannot
// be turned off that budget can be gone before the first word of text.
const MIN_TOKENS_WITH_THINKING = 1024;

// Anthropic rejects a text block whose text is empty *or* whitespace-only.
// Ye's history legitimately holds both — `Message.content` is `string | null`,
// and several pushes build their text from data — so the adapter is where they
// get dropped, not every producer upstream of it.
const hasText = (content: string | null | undefined): content is string =>
    typeof content === "string" && content.trim().length > 0;

const safeParseJson = (raw: string): unknown => {
    if (raw.length === 0) return {};
    try {
        return JSON.parse(raw);
    } catch {
        return {};
    }
};

const toAnthropicTool = (t: ToolDefinition): AnthropicTool => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
});

interface SplitResult {
    readonly systemTexts: readonly string[];
    readonly rest: readonly Message[];
}

// One system message becomes one system block. Joining them would be
// equivalent to Anthropic, but dario reads the block *structure* to tell a
// Claude-Code-shaped client from one it has to dress up as CC — see
// providers/dario/passthrough.ts.
const splitSystem = (messages: readonly Message[]): SplitResult => {
    const systemTexts: string[] = [];
    const rest: Message[] = [];
    for (const m of messages) {
        if (m.role === "system") {
            if (typeof m.content === "string" && m.content.length > 0) {
                systemTexts.push(m.content);
            }
            continue;
        }
        rest.push(m);
    }
    return { systemTexts, rest };
};

const buildAssistantContent = (msg: Message): AnthropicContentBlock[] => {
    const blocks: AnthropicContentBlock[] = [];
    if (hasText(msg.content)) {
        blocks.push({ type: "text", text: msg.content });
    }
    for (const tc of msg.tool_calls ?? []) {
        blocks.push({
            type: "tool_use",
            id: tc.id,
            name: tc.function.name,
            input: safeParseJson(tc.function.arguments),
        });
    }
    return blocks;
};

interface ReplayableThinking {
    readonly prefixHash: string;
    readonly blocks: readonly AnthropicContentBlock[];
}

const toThinkingBlock = (d: ReasoningDetail): AnthropicContentBlock | null => {
    if (d.type === "reasoning.encrypted") return { type: "redacted_thinking", data: d.data };
    if (d.type === "reasoning.text" && d.signature !== undefined) {
        return { type: "thinking", thinking: d.text, signature: d.signature };
    }
    return null;
};

// The thinking blocks a reply carried, in the order it carried them, or null
// when the message holds anything the Anthropic stream parser did not stamp.
const thinkingOf = (msg: Message): ReplayableThinking | null => {
    const details = msg.reasoning_details;
    const prefixHash = details?.[0]?.prefixHash;
    if (!details || prefixHash === undefined) return null;
    const blocks: AnthropicContentBlock[] = [];
    for (const d of details) {
        const block = toThinkingBlock(d);
        if (!block || d.format !== ANTHROPIC_REASONING_FORMAT || d.prefixHash !== prefixHash) {
            return null;
        }
        blocks.push(block);
    }
    return { prefixHash, blocks };
};

interface Converted {
    readonly messages: AnthropicMessage[];
    // Index into `messages` → the thinking that assistant message was sent with.
    readonly thinking: ReadonlyMap<number, ReplayableThinking>;
}

// An image block carries the stored file's path in `data` until the prefix
// hashes are taken (`inlineImages`): hashing megabytes of base64 on every
// request would say nothing the path does not, since a stored image's name is
// its content hash.
const imageBlocks = (
    refs: readonly ImageRef[] | undefined,
): (AnthropicImageBlock | AnthropicTextBlock)[] =>
    (refs ?? []).flatMap((ref): (AnthropicImageBlock | AnthropicTextBlock)[] => [
        { type: "image", source: { type: "base64", media_type: ref.mediaType, data: ref.path } },
        { type: "text", text: imageCaption(ref) },
    ]);

const toolResultContent = (m: Message): AnthropicToolResultBlock["content"] => {
    const text = typeof m.content === "string" ? m.content : "";
    if (!m.images || m.images.length === 0) return text;
    return [...(hasText(text) ? [{ type: "text" as const, text }] : []), ...imageBlocks(m.images)];
};

const MISSING_IMAGE = (path: string): string =>
    `[An image was here, but its stored copy ${path} no longer exists.]`;

const inlineBlock = <B extends AnthropicContentBlock>(block: B): B | AnthropicTextBlock => {
    if (block.type !== "image") return block;
    const data = readImageBase64(block.source.data);
    if (data === null) return { type: "text", text: MISSING_IMAGE(block.source.data) };
    return { ...block, source: { ...block.source, data } };
};

const inlineImages = (messages: AnthropicMessage[]): void => {
    for (const msg of messages) {
        msg.content = msg.content.map((block) => {
            if (block.type === "tool_result" && Array.isArray(block.content)) {
                return { ...block, content: block.content.map(inlineBlock) };
            }
            return inlineBlock(block);
        });
    }
};

// Convert Ye's flat OpenAI-style message list into Anthropic's shape:
//   - Adjacent `tool` results merge into a single user message with multiple
//     `tool_result` blocks (Anthropic's required shape).
//   - Assistant messages with tool_calls become content arrays of
//     [text?, tool_use, tool_use, ...]. Their thinking is set aside; whether
//     it goes back is decided once the prefix hashes are known.
//   - User text is always a block array, never a bare string: the last message
//     becomes one for its cache breakpoint, and the same message must look the
//     same on the next request or the thinking after it no longer matches.
const convertMessages = (rest: readonly Message[]): Converted => {
    const out: AnthropicMessage[] = [];
    const thinking = new Map<number, ReplayableThinking>();
    const pushUserBlock = (block: AnthropicContentBlock): void => {
        const last = out[out.length - 1];
        if (last && last.role === "user") last.content.push(block);
        else out.push({ role: "user", content: [block] });
    };
    for (const m of rest) {
        if (m.role === "user") {
            for (const b of imageBlocks(m.images)) pushUserBlock(b);
            if (hasText(m.content)) pushUserBlock({ type: "text", text: m.content });
            continue;
        }
        if (m.role === "assistant") {
            const blocks = buildAssistantContent(m);
            if (blocks.length === 0) continue;
            const kept = thinkingOf(m);
            if (kept) thinking.set(out.length, kept);
            out.push({ role: "assistant", content: blocks });
            continue;
        }
        if (m.role === "tool" && m.tool_call_id) {
            pushUserBlock({
                type: "tool_result",
                tool_use_id: m.tool_call_id,
                content: toolResultContent(m),
            });
            continue;
        }
    }
    return { messages: out, thinking };
};

// Put each reply's thinking back in front of it while the request still opens
// the way it did when the thinking was produced. A block whose prefix changed
// stays out for good, and since a change invalidates everything after it, what
// is left out is always the newest run, which the API accepts.
const replayThinking = (
    messages: AnthropicMessage[],
    thinking: ReadonlyMap<number, ReplayableThinking>,
    hashes: readonly string[],
): void => {
    for (const [i, kept] of thinking) {
        const msg = messages[i];
        if (!msg || kept.prefixHash !== hashes[i]) continue;
        msg.content = [...kept.blocks, ...msg.content];
    }
};

// Anthropic reads a request that ends on an assistant message as a prefill to
// continue, which Opus 4.7+ and the whole 5 family reject outright ("This model
// does not support assistant message prefill"). Ye never means that — every
// request it sends opens a fresh agent turn. The only way to land here is an
// empty trailing user message that `convertMessages` dropped, so the marker
// states exactly that instead of inventing a prompt. It also covers a history
// that emptied out completely, since a zero-message request is a 400 too.
//
// Deliberately plain text: dario shares this adapter and deletes tags like
// `<system-reminder>` on the way out, which would empty the block right back
// out again (see providers/dario/reminders.ts).
const CONTINUATION_MARKER =
    "(The turn continues. The message that belongs here carried no content.)";

const ensureUserTail = (messages: AnthropicMessage[]): void => {
    const last = messages[messages.length - 1];
    if (last && last.role !== "assistant") return;
    messages.push({ role: "user", content: [{ type: "text", text: CONTINUATION_MARKER }] });
};

// Cache markers on the last two blocks. The main prompt is the largest static
// segment of the request; auto-memory follows it in a block of its own and
// differs between sessions, so the main block needs a marker of its own for a
// new session to read it. With the tools and the tail that makes four, the
// API's limit.
const buildSystem = (texts: readonly string[]): AnthropicSystemBlock[] | undefined => {
    const blocks: AnthropicSystemBlock[] = texts
        .filter(hasText)
        .map((text) => ({ type: "text", text }));
    if (blocks.length === 0) return undefined;
    for (const block of blocks.slice(-2)) block.cache_control = { type: "ephemeral" };
    return blocks;
};

const isMarkable = (block: AnthropicContentBlock | undefined): boolean => {
    if (!block) return false;
    if (block.type === "text") return hasText(block.text);
    if (block.type === "tool_result") return block.content.length > 0;
    return false;
};

// Mark the last content block of the last message as a cache breakpoint. Each
// new turn places the breakpoint on its newest block, leaving a cache write
// behind that subsequent turns hit via Anthropic's 20-block lookback. Standard
// agentic pattern — see Anthropic's prompt-caching docs ("Caching messages").
//
// The marker never lands on an empty block: Anthropic answers
// "cache_control cannot be set for empty text blocks" with a non-retryable 400,
// which kills the turn outright. Walk back to the newest block that carries
// something, and mark nothing at all if the message has none.
const markLastMessageCacheable = (messages: AnthropicMessage[]): void => {
    const last = messages[messages.length - 1];
    if (!last) return;
    for (let i = last.content.length - 1; i >= 0; i--) {
        const block = last.content[i];
        if (!isMarkable(block)) continue;
        (block as AnthropicTextBlock | AnthropicToolResultBlock).cache_control = {
            type: "ephemeral",
        };
        return;
    }
};

export interface AnthropicRequest {
    readonly body: AnthropicRequestBody;
    // What a reply to this request stamps on its thinking (see prefix.ts).
    readonly prefixHash: string;
}

export const buildRequestBody = (
    input: ProviderInput,
    options: BuildOptions = {},
): AnthropicRequestBody => buildRequest(input, options).body;

export const buildRequest = (
    input: ProviderInput,
    options: BuildOptions = {},
): AnthropicRequest => {
    const { systemTexts, rest } = splitSystem(input.messages);
    const { messages, thinking } = convertMessages(rest);
    ensureUserTail(messages);

    const userTools: AnthropicTool[] =
        input.tools && input.tools.length > 0 ? input.tools.map(toAnthropicTool) : [];
    const builtin = input.providerOptions?.["builtinTools"];
    const builtinTools: AnthropicBuiltinTool[] = Array.isArray(builtin)
        ? (builtin.filter(
              (t) =>
                  typeof t === "object" &&
                  t !== null &&
                  typeof (t as { type?: unknown }).type === "string",
          ) as AnthropicBuiltinTool[])
        : [];
    const combined: (AnthropicTool | AnthropicBuiltinTool)[] = [...userTools, ...builtinTools];

    // Before any cache breakpoint or thinking block goes in: the API leaves
    // both out of its prefix comparison.
    const hashes = prefixHashes(systemTexts.filter(hasText), combined, messages);
    inlineImages(messages);

    const system = buildSystem(systemTexts);

    const body: AnthropicRequestBody = {
        model: input.model,
        messages,
        max_tokens: input.maxTokens ?? DEFAULT_MAX_TOKENS,
        stream: input.stream !== false,
    };

    if (system) body.system = system;

    if (combined.length > 0) {
        // Cache breakpoint on the last tool — the whole tools array is a
        // stable, sizeable prefix for any session that doesn't change tool
        // surface mid-conversation. Per Anthropic's prompt-caching docs:
        // "Tool definitions can be cached by placing cache_control on the
        // last tool in your tools array."
        const lastTool = combined[combined.length - 1];
        if (lastTool) {
            (lastTool as { cache_control?: { type: "ephemeral" } }).cache_control = {
                type: "ephemeral",
            };
        }
        body.tools = combined;
    }

    const thinkingOn = applyReasoning(body, input);
    // Internal calls (`reasoning: false`) are separate conversations with a
    // prompt of their own; no thinking from the main chain belongs there.
    if (thinkingOn && input.providerOptions?.["reasoning"] !== false) {
        replayThinking(messages, thinking, hashes);
    }
    markLastMessageCacheable(messages);

    // With thinking on, the API accepts temperature 1 only; Ye's callers only
    // ever ask for 0, on calls that turned thinking off.
    if (input.temperature !== undefined && !rejectsSampling(input.model) && !thinkingOn) {
        body.temperature = input.temperature;
    }

    if (options.serverFallbacks && supportsServerFallback(input.model)) {
        body.fallbacks = "default";
    }

    return { body, prefixHash: hashes[messages.length] ?? "" };
};

// `reasoning: false` is the cross-provider "this call does not need to think"
// flag internal calls set (internalCall.ts, titles, suggestions). Here it maps
// to the cheapest setting the model accepts — see ThinkingOff in models.ts.
// Otherwise the model gets adaptive thinking at the configured effort. Returns
// whether the request leaves thinking on.
const applyReasoning = (body: AnthropicRequestBody, input: ProviderInput): boolean => {
    const spec = thinkingSpecFor(input.model);
    const opts = input.providerOptions ?? {};

    if (opts["reasoning"] === false) {
        const low = clampEffort("low", spec.efforts);
        if (low !== undefined) body.output_config = { effort: low };
        if (spec.off === "disabled") body.thinking = { type: "disabled" };
        else if (spec.off === "between_tools") body.thinking = { type: "between_tools" };
        const stillThinks = spec.thinking === "adaptive" && spec.off === "omit";
        if (stillThinks) body.max_tokens = Math.max(body.max_tokens, MIN_TOKENS_WITH_THINKING);
        return stillThinks;
    }

    if (spec.thinking === "none") return false;

    body.thinking = spec.summarized
        ? { type: "adaptive", display: "summarized" }
        : { type: "adaptive" };
    const requested = isClaudeEffort(opts["effort"]) ? opts["effort"] : DEFAULT_EFFORT;
    const effort = clampEffort(requested, spec.efforts);
    if (effort !== undefined) body.output_config = { effort };
    body.max_tokens = Math.max(body.max_tokens, MIN_TOKENS_WITH_THINKING);
    return true;
};
