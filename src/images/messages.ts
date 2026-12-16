import { readFileSync } from "node:fs";
import type { Message } from "../providers/types.ts";
import type { ToolResult } from "../tools/types.ts";
import { type ImageRef, isImageToolValue } from "./types.ts";

// Claude bills an image at one token per 28×28 tile, capped at 4784 on the
// high-resolution models. The shapers' chars/4 estimate would otherwise count
// the stored path, a few dozen characters, for a screenshot worth thousands.
const MAX_IMAGE_TOKENS = 4784;

export const imageTokens = (ref: ImageRef): number =>
    Math.min(MAX_IMAGE_TOKENS, Math.ceil(ref.width / 28) * Math.ceil(ref.height / 28));

export const messageImageTokens = (m: Message): number =>
    (m.images ?? []).reduce((n, ref) => n + imageTokens(ref), 0);

// What the model is told beside the pixels: where the image came from, so it
// can Read or hand on the file, and the scale, so coordinates it reads off a
// downscaled image can be mapped back.
export const imageCaption = (ref: ImageRef): string => {
    const label = ref.tag !== undefined ? `Image #${ref.tag}` : "Image";
    const parts: string[] = [];
    if (ref.source !== undefined) parts.push(`source: ${ref.source}`);
    if (ref.width !== ref.originalWidth || ref.height !== ref.originalHeight) {
        const scale = (ref.originalWidth / ref.width).toFixed(2);
        parts.push(
            `original ${ref.originalWidth}x${ref.originalHeight}, shown at ${ref.width}x${ref.height}; multiply coordinates by ${scale} for the original`,
        );
    }
    return parts.length > 0 ? `[${label}: ${parts.join(", ")}]` : `[${label}]`;
};

// Stored images never change (the file name is their hash), so a session that
// re-sends the same screenshot every turn reads it from disk once. Bounded:
// one base64 image can be 5 MB.
const CACHE_LIMIT = 16;
const base64Cache = new Map<string, string>();

export const readImageBase64 = (path: string): string | null => {
    const hit = base64Cache.get(path);
    if (hit !== undefined) {
        base64Cache.delete(path);
        base64Cache.set(path, hit);
        return hit;
    }
    let data: string;
    try {
        data = readFileSync(path).toString("base64");
    } catch {
        return null;
    }
    base64Cache.set(path, data);
    if (base64Cache.size > CACHE_LIMIT) {
        const oldest = base64Cache.keys().next().value;
        if (oldest !== undefined) base64Cache.delete(oldest);
    }
    return data;
};

const renderResult = (result: ToolResult): string => {
    if (!result.ok) return `Error: ${result.error}`;
    if (typeof result.value === "string") return result.value;
    if (isImageToolValue(result.value)) return result.value.text;
    return JSON.stringify(result.value);
};

// The one place a tool result becomes a history message, shared by the live
// pipeline and transcript replay so a resumed session sends what the live one
// did, image included.
export const toolResultMessage = (callId: string, result: ToolResult): Message => {
    const image = result.ok && isImageToolValue(result.value) ? result.value.image : null;
    return {
        role: "tool",
        tool_call_id: callId,
        content: renderResult(result),
        ...(image ? { images: [image] } : {}),
    };
};

// For a provider whose adapter sends no images: each message that carried some
// says so in its text instead, so the model never answers as if it saw them.
export const withoutImages = (messages: readonly Message[]): readonly Message[] => {
    if (!messages.some((m) => m.images && m.images.length > 0)) return messages;
    return messages.map((m) => {
        if (!m.images || m.images.length === 0) return m;
        const { images, ...rest } = m;
        const note = `[${images.map(imageCaption).join(" ")} not sent: this model provider does not receive images, so you cannot see ${images.length === 1 ? "it" : "them"}.]`;
        const text = typeof m.content === "string" && m.content.length > 0 ? m.content : "";
        return { ...rest, content: text.length > 0 ? `${text}\n${note}` : note };
    });
};
