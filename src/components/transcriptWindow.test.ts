import { describe, expect, test } from "bun:test";
import { AT_BOTTOM, maxOffset, resolveOffset, transcriptWindow } from "./transcriptWindow.ts";

describe("scrolling", () => {
    test("the furthest up shows the first row above the 'rows below' line", () => {
        expect(maxOffset(100, 20)).toBe(81);
        expect(maxOffset(10, 20)).toBe(0);
    });

    test("at the bottom the view follows new output", () => {
        expect(resolveOffset(AT_BOTTOM, 500, 20)).toBe(0);
    });

    test("scrolled up, output arriving below keeps the rows being read in place", () => {
        expect(resolveOffset({ offset: 30, total: 200 }, 210, 20)).toBe(40);
    });

    test("a transcript that shrank clamps the offset to what still fits", () => {
        expect(resolveOffset({ offset: 100, total: 2000 }, 300, 20)).toBe(0);
        expect(resolveOffset({ offset: 300, total: 400 }, 300, 20)).toBe(200);
    });
});

describe("transcriptWindow", () => {
    test("at the bottom it draws the newest units that fill the pane", () => {
        expect(transcriptWindow([5, 5, 5, 5], 0, 8)).toEqual({ start: 2, end: 4, shift: 0 });
    });

    test("everything is drawn when it all fits", () => {
        expect(transcriptWindow([2, 2, 2], 0, 100)).toEqual({ start: 0, end: 3, shift: 0 });
    });

    test("scrolling past whole units stops drawing them", () => {
        expect(transcriptWindow([5, 5, 5, 5], 10, 8)).toEqual({ start: 0, end: 2, shift: 0 });
    });

    test("scrolling into a unit pushes its lower rows below the pane", () => {
        expect(transcriptWindow([5, 5, 5, 5], 3, 8)).toEqual({ start: 1, end: 4, shift: 3 });
    });

    test("one unit taller than the pane is still drawn", () => {
        expect(transcriptWindow([500], 0, 10)).toEqual({ start: 0, end: 1, shift: 0 });
    });

    test("an empty transcript draws nothing", () => {
        expect(transcriptWindow([], 0, 40)).toEqual({ start: 0, end: 0, shift: 0 });
    });
});
