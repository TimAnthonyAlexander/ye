import { describe, expect, test } from "bun:test";
import {
    asImagePath,
    isTempScreenshot,
    replaceImagePaths,
    tagStartBefore,
    tagsIn,
} from "./paste.ts";

const tagging = (): ((path: string) => string) => {
    let n = 0;
    return () => `[Image #${++n}]`;
};

describe("asImagePath", () => {
    test("unescapes a dragged path with spaces", () => {
        expect(asImagePath("/tmp/Screenshot\\ 2026-12-16\\ at\\ 1.12.43\\ PM.png")).toBe(
            "/tmp/Screenshot 2026-12-16 at 1.12.43 PM.png",
        );
    });

    test("strips the quotes some terminals add", () => {
        expect(asImagePath("'/tmp/a b.jpg'")).toBe("/tmp/a b.jpg");
        expect(asImagePath('"/tmp/a.webp"')).toBe("/tmp/a.webp");
    });

    test("rejects a non-image extension", () => {
        expect(asImagePath("/tmp/notes.txt")).toBeNull();
        expect(asImagePath("/tmp/doc.pdf")).toBeNull();
    });
});

describe("replaceImagePaths", () => {
    test("returns null when the paste names no image", () => {
        expect(replaceImagePaths("just some text", tagging())).toBeNull();
    });

    test("replaces one dragged path and puts a space after the tag", () => {
        expect(replaceImagePaths("/tmp/a\\ b.png", tagging())).toBe("[Image #1] ");
    });

    test("keeps one space when the terminal already appended one", () => {
        expect(replaceImagePaths("/tmp/a.png ", tagging())).toBe("[Image #1] ");
    });

    test("splits a multi-file drag on the space before each path", () => {
        expect(replaceImagePaths("/tmp/a.png /tmp/b\\ c.jpg", tagging())).toBe(
            "[Image #1] [Image #2] ",
        );
    });

    test("splits newline-separated paths and keeps non-image lines", () => {
        expect(replaceImagePaths("/tmp/a.png\n/tmp/readme.md", tagging())).toBe(
            "[Image #1]\n/tmp/readme.md",
        );
    });

    test("keeps a path the resolver declines", () => {
        expect(replaceImagePaths("/tmp/gone.png", () => null)).toBeNull();
    });

    test("leaves a path inside a sentence alone", () => {
        expect(replaceImagePaths("look at /tmp/a.png please", tagging())).toBeNull();
    });
});

describe("tagStartBefore", () => {
    test("finds the tag ending at the cursor", () => {
        expect(tagStartBefore("see [Image #12] now", 15)).toBe(4);
    });

    test("is null when the cursor is not right after a tag's ]", () => {
        expect(tagStartBefore("see [Image #12] now", 16)).toBeNull();
        expect(tagStartBefore("see [Image #12] now", 14)).toBeNull();
        expect(tagStartBefore("plain ]", 7)).toBeNull();
    });
});

test("tagsIn reads every tag in order", () => {
    expect(tagsIn("[Image #2] then [Image #10] and [Image #2]")).toEqual([2, 10, 2]);
});

test("isTempScreenshot matches the macOS thumbnail folder", () => {
    expect(
        isTempScreenshot(
            "/var/folders/k3/x/T/TemporaryItems/NSIRD_screencaptureui_8Ny3dB/Screenshot 2026-12-16 at 1.12.43 PM.png",
        ),
    ).toBe(true);
    expect(isTempScreenshot("/Users/me/Desktop/Screenshot.png")).toBe(false);
});
