import { describe, expect, test } from "bun:test";
import { Text } from "ink";
import { createElement } from "react";
import { advanceClock, clockRunning, frameAt, retainClock, useAnimationTime } from "./clock.ts";
import { mountFrame } from "./renderFrame.ts";

describe("clock lifetime", () => {
    test("ticks only while something holds it", () => {
        expect(clockRunning()).toBe(false);
        const a = retainClock();
        const b = retainClock();
        expect(clockRunning()).toBe(true);
        a();
        expect(clockRunning()).toBe(true);
        a();
        expect(clockRunning()).toBe(true);
        b();
        expect(clockRunning()).toBe(false);
    });

    test("a mounted consumer holds it and releases it on unmount", async () => {
        const settle = () => new Promise((r) => setTimeout(r, 10));
        const Consumer = () => createElement(Text, null, `t=${useAnimationTime() % 1000}`);
        const mounted = mountFrame(createElement(Consumer), 20);
        await settle();
        expect(clockRunning()).toBe(true);
        const before = mounted.frame();
        await new Promise((r) => setTimeout(r, 5));
        advanceClock();
        // React 19 commits a state update made outside an event a macrotask later.
        await Bun.sleep(0);
        expect(mounted.frame()).not.toBe(before);
        mounted.unmount();
        await settle();
        expect(clockRunning()).toBe(false);
    });
});

describe("frameAt", () => {
    test("derives the frame from elapsed time, not from a tick count", () => {
        expect(frameAt(0, 120, 8)).toBe(0);
        expect(frameAt(119, 120, 8)).toBe(0);
        expect(frameAt(120, 120, 8)).toBe(1);
        expect(frameAt(120 * 8 + 5, 120, 8)).toBe(0);
        expect(frameAt(120 * 11, 120, 8)).toBe(3);
    });

    test("a clock behind the start time holds the first frame", () => {
        expect(frameAt(-500, 120, 8)).toBe(0);
    });
});
