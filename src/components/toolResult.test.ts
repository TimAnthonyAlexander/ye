import { describe, expect, test } from "bun:test";
import {
    expandedResultLines,
    shellOutputLines,
    VERBOSE_MAX_CHARS,
    VERBOSE_MAX_LINES,
} from "./toolResult.ts";

describe("expandedResultLines", () => {
    test("nothing to show for a missing or empty result", () => {
        expect(expandedResultLines(undefined)).toEqual([]);
        expect(expandedResultLines({ ok: true, value: "" })).toEqual([]);
        expect(expandedResultLines({ ok: true, value: "   \n  " })).toEqual([]);
    });

    test("a successful result is shown in full", () => {
        expect(expandedResultLines({ ok: true, value: "a\nb\nc" })).toEqual(["a", "b", "c"]);
    });

    test("a multi-line error is shown whole", () => {
        const error = `${"x".repeat(300)}\nsecond line`;
        expect(expandedResultLines({ ok: false, error })).toEqual(["x".repeat(300), "second line"]);
    });

    test("a long one-line error is shown past the collapsed width", () => {
        const error = `${"x".repeat(300)}TAIL`;
        expect(expandedResultLines({ ok: false, error })).toEqual([error]);
    });

    test("non-string values have nothing to render", () => {
        expect(expandedResultLines({ ok: true, value: { a: 1 } })).toEqual([]);
    });

    test("trailing blank lines are trimmed", () => {
        expect(expandedResultLines({ ok: true, value: "a\nb\n\n\n" })).toEqual(["a", "b"]);
    });

    test("line count is capped with an explicit marker", () => {
        const value = Array.from({ length: 250 }, (_, i) => `line ${i}`).join("\n");
        const out = expandedResultLines({ ok: true, value });
        expect(out.length).toBe(VERBOSE_MAX_LINES + 1);
        expect(out[VERBOSE_MAX_LINES - 1]).toBe(`line ${VERBOSE_MAX_LINES - 1}`);
        expect(out[VERBOSE_MAX_LINES]).toBe(`… ${250 - VERBOSE_MAX_LINES} more lines`);
    });

    test("one dropped line is singular", () => {
        const value = Array.from({ length: VERBOSE_MAX_LINES + 1 }, (_, i) => `l${i}`).join("\n");
        const out = expandedResultLines({ ok: true, value });
        expect(out[out.length - 1]).toBe("… 1 more line");
    });

    test("a huge single line is truncated and says so", () => {
        const out = expandedResultLines({ ok: true, value: "y".repeat(VERBOSE_MAX_CHARS * 3) });
        expect(out.length).toBe(2);
        expect(out[0]?.length).toBe(VERBOSE_MAX_CHARS);
        expect(out[1]).toBe("… truncated");
    });

    test("a megabyte of output stays bounded", () => {
        const value = Array.from({ length: 20_000 }, (_, i) => `row ${i} ${"z".repeat(50)}`).join(
            "\n",
        );
        const out = expandedResultLines({ ok: true, value });
        expect(out.length).toBeLessThanOrEqual(VERBOSE_MAX_LINES + 1);
        expect(out.join("\n").length).toBeLessThanOrEqual(VERBOSE_MAX_CHARS + 64);
        expect(out[out.length - 1]).toMatch(/^… \d+ more lines$/);
    });
});

describe("shellOutputLines", () => {
    test("drops the bash wrapper and stderr tags", () => {
        const value =
            '<bash exit_code="1" duration_ms="5">\n M src/a.ts\n<stderr>\nwarning: x\n</stderr>\n</bash>';
        expect(shellOutputLines({ ok: true, value })).toEqual([" M src/a.ts", "warning: x"]);
    });

    test("a silent command says so", () => {
        const value =
            '<bash exit_code="0" duration_ms="5">\n(command completed with no output)\n</bash>';
        expect(shellOutputLines({ ok: true, value })).toEqual([
            "(command completed with no output)",
        ]);
    });
});
