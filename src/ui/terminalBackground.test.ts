import { describe, expect, test } from "bun:test";
import { isLight, scanReplies, surfacesFor } from "./terminalBackground.ts";

describe("scanReplies", () => {
    test("takes a background reply out and reads its channels", () => {
        const scan = scanReplies("a\x1b]11;rgb:1e1e/2020/ffff\x07b", true);
        expect(scan.rest).toBe("ab");
        expect(scan.replies).toEqual([{ kind: "background", rgb: { r: 30, g: 32, b: 255 } }]);
        expect(scan.waiting).toBe(false);
    });

    test("reads two-digit channels and an ST terminator", () => {
        const scan = scanReplies("\x1b]11;rgb:ff/80/00\x1b\\", true);
        expect(scan.replies).toEqual([{ kind: "background", rgb: { r: 255, g: 128, b: 0 } }]);
        expect(scan.rest).toBe("");
    });

    test("takes a device attributes reply out", () => {
        const scan = scanReplies("\x1b[?62;22cx", false);
        expect(scan.replies).toEqual([{ kind: "attributes" }]);
        expect(scan.rest).toBe("x");
    });

    test("waits on a cut-off reply only while one is expected", () => {
        expect(scanReplies("\x1b]11;rgb:1e1e/20", true).waiting).toBe(true);
        expect(scanReplies("\x1b]", true).waiting).toBe(true);
        expect(scanReplies("\x1b]", false).waiting).toBe(false);
    });

    test("leaves keys alone", () => {
        const scan = scanReplies("\x1b[A\x7fhi", true);
        expect(scan.replies).toEqual([]);
        expect(scan.rest).toBe("\x1b[A\x7fhi");
        expect(scan.waiting).toBe(false);
    });
});

describe("surfacesFor", () => {
    test("lifts a dark background toward white", () => {
        const dark = { r: 30, g: 30, b: 30 };
        expect(isLight(dark)).toBe(false);
        expect(surfacesFor(dark)).toEqual({
            surface: "#2e2e2e",
            surfaceRaised: "#393939",
            selection: "#505050",
        });
    });

    test("darkens a light background", () => {
        const light = { r: 255, g: 255, b: 255 };
        expect(isLight(light)).toBe(true);
        expect(surfacesFor(light)).toEqual({
            surface: "#f2f2f2",
            surfaceRaised: "#e8e8e8",
            selection: "#d6d6d6",
        });
    });
});
