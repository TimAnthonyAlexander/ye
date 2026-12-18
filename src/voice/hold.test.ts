import { describe, expect, test } from "bun:test";
import { HOLD_SPACES, HoldDetector } from "./hold.ts";

// A held key as the terminal sends it: the press, the OS's initial delay, then
// repeats at a steady pace.
const hold = (detector: HoldDetector, start: number, delay: number, every: number) => {
    const results: (number | null)[] = [detector.space(1, start)];
    for (let i = 1; i < HOLD_SPACES; i++) {
        results.push(detector.space(1, start + delay + (i - 1) * every));
    }
    return results;
};

describe("HoldDetector", () => {
    test("a held key is a hold once it has repeated", () => {
        const detector = new HoldDetector();
        expect(hold(detector, 1000, 225, 30)).toEqual([null, null, null, HOLD_SPACES]);
    });

    test("a slow initial delay still counts", () => {
        const detector = new HoldDetector();
        expect(hold(detector, 1000, 700, 90).at(-1)).toBe(HOLD_SPACES);
    });

    test("spaces typed by hand are not a hold", () => {
        const detector = new HoldDetector();
        const at = [1000, 1300, 1550, 1800, 2100];
        expect(at.map((t) => detector.space(1, t))).toEqual([null, null, null, null, null]);
    });

    test("another key in between starts the count over", () => {
        const detector = new HoldDetector();
        detector.space(1, 1000);
        detector.space(1, 1225);
        detector.other();
        expect(detector.space(1, 1255)).toBeNull();
        expect(detector.space(1, 1285)).toBeNull();
    });

    test("repeats bunched into one chunk count one by one", () => {
        const detector = new HoldDetector();
        detector.space(1, 1000);
        expect(detector.space(3, 1300)).toBe(4);
    });

    test("the release gap follows the repeat pace, with a floor", () => {
        const fast = new HoldDetector();
        hold(fast, 1000, 225, 30);
        expect(fast.releaseGapMs()).toBe(200);
        const slow = new HoldDetector();
        hold(slow, 1000, 400, 100);
        expect(slow.releaseGapMs()).toBe(300);
    });
});
