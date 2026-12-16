import { expect, test } from "bun:test";
import { addDraftImage, newImageDraft, takeDraftImages } from "./draft.ts";
import type { Prepared } from "./prepare.ts";

const ok = (tag: number): Promise<Prepared> =>
    Promise.resolve({
        ok: true,
        ref: {
            path: `/store/${tag}.png`,
            mediaType: "image/png",
            width: 10,
            height: 10,
            originalWidth: 10,
            originalHeight: 10,
            tag,
        },
    });

test("only images whose tag is still in the text are sent", async () => {
    const draft = newImageDraft();
    expect(addDraftImage(draft, ok)).toBe("[Image #1]");
    expect(addDraftImage(draft, ok)).toBe("[Image #2]");
    const taken = await takeDraftImages(draft, "see [Image #2]");
    expect(taken.images.map((i) => i.tag)).toEqual([2]);
    expect(taken.errors).toEqual([]);
});

test("taking empties the draft and restarts the numbering", async () => {
    const draft = newImageDraft();
    addDraftImage(draft, ok);
    await takeDraftImages(draft, "[Image #1]");
    expect(draft.pending.size).toBe(0);
    expect(addDraftImage(draft, ok)).toBe("[Image #1]");
});

test("a failed image is reported, a thrown one too", async () => {
    const draft = newImageDraft();
    addDraftImage(draft, () => Promise.resolve({ ok: false, error: "not an image" }));
    addDraftImage(draft, () => Promise.reject(new Error("disk full")));
    const taken = await takeDraftImages(draft, "[Image #1] [Image #2]");
    expect(taken.images).toEqual([]);
    expect(taken.errors).toEqual(["Image #1: not an image", "Image #2: disk full"]);
});
