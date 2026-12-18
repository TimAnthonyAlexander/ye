import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkWake, wakeSettings } from "./wake.ts";
import { WakeTest, describeResult } from "./wakeTest.ts";

const roots: string[] = [];
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const settings = wakeSettings({});

const newTest = (): WakeTest => {
    const root = mkdtempSync(join(tmpdir(), "ye-wake-test-"));
    roots.push(root);
    return new WakeTest(settings, join(root, "wake-test.log"), "hey clanker");
};

describe("checkWake", () => {
    test("counts every wake phrase in a phrase", () => {
        expect(checkWake("Hey, Clanker.", settings)).toEqual({ hits: 1, closest: null });
        expect(checkWake("Hey Clanker. Hey Clanka.", settings).hits).toBe(2);
    });

    test("a miss names the closest words and how far off they are", () => {
        expect(checkWake("Clanker, do it.", settings)).toEqual({
            hits: 0,
            closest: { words: "clanker", off: 3 },
        });
        expect(checkWake("", settings)).toEqual({ hits: 0, closest: null });
    });
});

describe("WakeTest", () => {
    test("checks each phrase once as it closes and logs it", () => {
        const t = newTest();
        expect(t.frame({ sentences: ["before the test"], partial: "" }, 0)).toEqual([]);
        expect(t.frame({ sentences: ["before the test"], partial: "Hey" }, 1000)).toEqual([]);
        const closed = t.frame(
            { sentences: ["before the test", "Hey, Clanker."], partial: "" },
            2500,
        );
        expect(closed.map((r) => [r.text, r.check.hits, r.seconds])).toEqual([
            ["Hey, Clanker.", 1, 1.5],
        ]);
        t.frame(
            { sentences: ["before the test", "Hey, Clanker.", "A clanker."], partial: "" },
            4000,
        );
        t.frame(
            { sentences: ["before the test", "Hey, Clanker.", "A clanker.", ""], partial: "" },
            5000,
        );

        expect(t.finish()).toMatchObject({ phrases: 2, woke: 1, hits: 1 });
        const log = readFileSync(t.logPath, "utf8");
        expect(log).toContain('✓ "Hey, Clanker." (1.5s)');
        expect(log).toContain('✗ "A clanker." · closest "a clanker", 3 letters off');
        expect(log).toContain("· noise, no words");
        expect(log).toContain("woke on 1 of 2 phrases · 1 wake phrases heard");
        expect(log).not.toContain("before the test");
    });

    test("describes two wake phrases in one phrase", () => {
        expect(
            describeResult({
                text: "Hey Clanker, hey Clanker",
                check: { hits: 2, closest: null },
                seconds: null,
            }),
        ).toBe('✓ "Hey Clanker, hey Clanker" · 2 wake phrases');
    });
});
