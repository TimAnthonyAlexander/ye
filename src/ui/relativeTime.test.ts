import { describe, expect, test } from "bun:test";
import { formatRelativeTime, RELATIVE_TIME_WIDTH } from "./relativeTime.ts";

describe("formatRelativeTime", () => {
    const now = new Date(2026, 11, 16, 12, 0);

    test.each([
        ["today", new Date(2026, 11, 16, 9, 5)],
        ["yesterday", new Date(2026, 11, 15, 23, 59)],
        ["this week", new Date(2026, 11, 12, 8, 0)],
        ["older", new Date(2026, 7, 27, 15, 43)],
    ])("%s renders at the fixed width", (_label, at) => {
        expect(formatRelativeTime(at.toISOString(), now)).toHaveLength(RELATIVE_TIME_WIDTH);
    });

    test("an unparseable stamp is padded to the same width", () => {
        expect(formatRelativeTime("not-a-date", now)).toHaveLength(RELATIVE_TIME_WIDTH);
    });
});
