import { statSync } from "node:fs";
import { imageCaption, imageTokens } from "../../images/messages.ts";
import type { ImageRef } from "../../images/types.ts";
import type { Message } from "../../providers/index.ts";
import type { Shaper, ShaperContext, ShaperResult } from "./types.ts";

// Images ride in every request as base64, and a request body has a size limit:
// dario refuses anything over 10 MB, the API over 32 MB, and a 1M-token history
// is about 4 MB of text on its own. Past the trigger, the oldest images go until
// the rest fit under the floor. The gap between the two keeps this from firing
// on every new screenshot, since each trim rewrites old messages and costs the
// prompt cache from there on.
export const IMAGE_BYTES_TRIGGER = 5 * 1024 * 1024;
export const IMAGE_BYTES_FLOOR = 2.5 * 1024 * 1024;
// The API refuses more than 100 images in one request.
export const IMAGE_COUNT_TRIGGER = 100;
export const IMAGE_COUNT_FLOOR = 50;

const base64Bytes = (ref: ImageRef): number => {
    try {
        return Math.ceil(statSync(ref.path).size / 3) * 4;
    } catch {
        return 0;
    }
};

interface Sent {
    readonly index: number;
    readonly ref: ImageRef;
    readonly bytes: number;
}

const dropped = (m: Message, gone: readonly ImageRef[]): Message => {
    const images = (m.images ?? []).filter((ref) => !gone.includes(ref));
    const { images: _, ...rest } = m;
    const note = `[${gone.map(imageCaption).join(" ")} no longer sent: older images are dropped to keep requests under the size limit. Read the source file to see it again.]`;
    const text = typeof m.content === "string" ? m.content : "";
    return {
        ...rest,
        content: text.length > 0 ? `${text}\n${note}` : note,
        ...(images.length > 0 ? { images } : {}),
    };
};

const run = async (ctx: ShaperContext): Promise<ShaperResult> => {
    const { state } = ctx;
    if (!ctx.provider.capabilities.vision) return "skip";
    const sent: Sent[] = [];
    state.history.forEach((m, index) => {
        for (const ref of m.images ?? []) sent.push({ index, ref, bytes: base64Bytes(ref) });
    });
    let bytes = sent.reduce((n, s) => n + s.bytes, 0);
    let count = sent.length;
    if (bytes <= IMAGE_BYTES_TRIGGER && count <= IMAGE_COUNT_TRIGGER) return "skip";

    const gone = new Map<number, ImageRef[]>();
    for (const s of sent) {
        if (count <= 1) break;
        if (bytes <= IMAGE_BYTES_FLOOR && count <= IMAGE_COUNT_FLOOR) break;
        gone.set(s.index, [...(gone.get(s.index) ?? []), s.ref]);
        bytes -= s.bytes;
        count -= 1;
        ctx.budget.tokensFreedThisTurn += imageTokens(s.ref);
    }
    for (const [index, refs] of gone) {
        const m = state.history[index];
        if (m) state.history[index] = dropped(m, refs);
    }
    return "applied";
};

export const imageTrim: Shaper = {
    name: "image trim",
    run,
};
