import { imageTag, tagsIn } from "./paste.ts";
import type { Prepared } from "./prepare.ts";
import type { ImageRef } from "./types.ts";

// Images pasted into the prompt being written. Each is stored in the background
// the moment it is pasted, so the tag appears at once; the send waits for it.
// Only images whose tag is still in the text at send time go out, so deleting
// a tag is how an image is taken back out.
export interface ImageDraft {
    readonly pending: Map<number, Promise<Prepared>>;
    next: number;
}

export const newImageDraft = (): ImageDraft => ({ pending: new Map(), next: 1 });

export const addDraftImage = (
    draft: ImageDraft,
    start: (tag: number) => Promise<Prepared>,
): string => {
    const tag = draft.next;
    draft.next += 1;
    // Caught here: a draft can be abandoned, and nobody would await its failure.
    const job = start(tag).catch(
        (err: unknown): Prepared => ({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
        }),
    );
    draft.pending.set(tag, job);
    return imageTag(tag);
};

export interface TakenImages {
    readonly images: readonly ImageRef[];
    readonly errors: readonly string[];
}

// Empties the draft: tag numbers start over with the next prompt.
export const takeDraftImages = async (draft: ImageDraft, text: string): Promise<TakenImages> => {
    const pending = new Map(draft.pending);
    draft.pending.clear();
    draft.next = 1;
    const images: ImageRef[] = [];
    const errors: string[] = [];
    for (const tag of new Set(tagsIn(text))) {
        const job = pending.get(tag);
        if (!job) continue;
        const result = await job;
        if (result.ok) images.push(result.ref);
        else errors.push(`Image #${tag}: ${result.error}`);
    }
    return { images, errors };
};
