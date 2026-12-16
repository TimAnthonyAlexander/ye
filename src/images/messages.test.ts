import { expect, test } from "bun:test";
import type { Message } from "../providers/types.ts";
import { imageCaption, imageTokens, toolResultMessage, withoutImages } from "./messages.ts";
import type { ImageRef } from "./types.ts";

const ref: ImageRef = {
    path: "/store/abc.png",
    mediaType: "image/png",
    width: 2000,
    height: 1073,
    originalWidth: 3300,
    originalHeight: 1770,
    source: "/Users/me/shot.png",
    tag: 1,
};

test("imageTokens counts 28px tiles and caps at the model limit", () => {
    expect(imageTokens({ ...ref, width: 280, height: 140 })).toBe(50);
    expect(imageTokens(ref)).toBe(Math.min(4784, 72 * 39));
    expect(imageTokens({ ...ref, width: 2000, height: 2000 })).toBe(4784);
});

test("the caption names the source and the scale", () => {
    expect(imageCaption(ref)).toBe(
        "[Image #1: source: /Users/me/shot.png, original 3300x1770, shown at 2000x1073; multiply coordinates by 1.65 for the original]",
    );
    expect(imageCaption({ ...ref, source: undefined, width: 3300, height: 1770 })).toBe(
        "[Image #1]",
    );
});

test("an image tool value becomes its text plus the image", () => {
    const m = toolResultMessage("call_1", {
        ok: true,
        value: { kind: "image", text: '<read path="x">', image: ref },
    });
    expect(m).toEqual({
        role: "tool",
        tool_call_id: "call_1",
        content: '<read path="x">',
        images: [ref],
    });
});

test("withoutImages replaces images with a note and leaves the rest alone", () => {
    const plain: Message = { role: "assistant", content: "hi" };
    const messages: Message[] = [plain, { role: "user", content: "what is this?", images: [ref] }];
    const out = withoutImages(messages);
    expect(out[0]).toBe(plain);
    expect(out[1]?.images).toBeUndefined();
    expect(out[1]?.content).toStartWith("what is this?\n[[Image #1: source: /Users/me/shot.png");
    expect(out[1]?.content).toContain("you cannot see it");
});

test("withoutImages returns the same array when nothing carries an image", () => {
    const messages: Message[] = [{ role: "user", content: "x" }];
    expect(withoutImages(messages)).toBe(messages);
});
