import { describe, expect, test } from "bun:test";
import { consumeMouse, frameOf, onWheel } from "./screen.ts";

describe("frameOf", () => {
    test("a frame is kept without the erase sequences in front of it", () => {
        expect(frameOf("\x1b[2K\x1b[1A\x1b[2K\x1b[Ghello\n")).toBe("hello\n");
        expect(frameOf("\x1b[2J\x1b[3J\x1b[Hhello")).toBe("hello");
    });

    test("a write of bare control sequences is no frame", () => {
        expect(frameOf("\x1b[?25l")).toBeNull();
        expect(frameOf("\x1b[2K\x1b[G")).toBeNull();
    });

    test("styling inside a frame is kept", () => {
        expect(frameOf("\x1b[1mbold\x1b[22m\n")).toBe("\x1b[1mbold\x1b[22m\n");
    });

    test("the cursor's walk to the bottom and back to the caret is no part of the frame", () => {
        const back = "\x1b[?25l\x1b[3B\x1b[1G";
        const erase = "\x1b[2K\x1b[1A\x1b[2K\x1b[G";
        const toCaret = "\x1b[4A\x1b[7G\x1b[?25h";
        expect(frameOf(`${back}${erase}a\nb\n${toCaret}`)).toBe("a\nb\n");
        expect(frameOf(`\x1b[?25l\x1b[3B\x1b[1G${toCaret}`)).toBeNull();
    });
});

describe("consumeMouse", () => {
    const wheel = (key: string): readonly string[] => {
        const seen: string[] = [];
        const off = onWheel((direction) => seen.push(direction));
        const consumed = consumeMouse(key);
        off();
        return consumed ? seen : ["not consumed"];
    };

    test("wheel notches scroll, with or without a modifier held", () => {
        expect(wheel("\x1b[<64;10;5M")).toEqual(["up"]);
        expect(wheel("\x1b[<65;10;5M")).toEqual(["down"]);
        expect(wheel("\x1b[<69;10;5M")).toEqual(["down"]);
    });

    test("clicks and releases are swallowed without scrolling", () => {
        expect(wheel("\x1b[<0;10;5M")).toEqual([]);
        expect(wheel("\x1b[<0;10;5m")).toEqual([]);
        expect(wheel("\x1b[<32;11;5M")).toEqual([]);
    });

    test("anything that is not a mouse report reaches the input", () => {
        expect(wheel("\x1b[A")).toEqual(["not consumed"]);
        expect(wheel("a")).toEqual(["not consumed"]);
    });
});
