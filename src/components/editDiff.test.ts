import { describe, expect, test } from "bun:test";
import { computeEditDiff, type DiffSegment } from "./editDiff.ts";

const segs = (...s: DiffSegment[]): readonly DiffSegment[] => s;

describe("computeEditDiff — basic shapes", () => {
    test("pure addition at end keeps original lines as eq context", () => {
        const out = computeEditDiff("a\nb", "a\nb\nc");
        expect(out.truncated).toBe(false);
        expect(out.segments).toEqual(
            segs({ type: "eq", line: "a" }, { type: "eq", line: "b" }, { type: "add", line: "c" }),
        );
    });

    test("pure deletion keeps surviving lines as eq context", () => {
        const out = computeEditDiff("a\nb\nc", "a\nc");
        expect(out.segments).toEqual(
            segs({ type: "eq", line: "a" }, { type: "del", line: "b" }, { type: "eq", line: "c" }),
        );
    });

    test("single-line replace shows del then add, no surrounding context invented", () => {
        const out = computeEditDiff("x", "y");
        expect(out.segments).toEqual(segs({ type: "del", line: "x" }, { type: "add", line: "y" }));
    });

    test("inserting a line in the middle does NOT re-emit unchanged neighbors as -/+", () => {
        const oldStr = "let a;\nlet b;\nlet c;";
        const newStr = "let a;\nlet b;\nlet NEW;\nlet c;";
        const out = computeEditDiff(oldStr, newStr);
        expect(out.segments).toEqual(
            segs(
                { type: "eq", line: "let a;" },
                { type: "eq", line: "let b;" },
                { type: "add", line: "let NEW;" },
                { type: "eq", line: "let c;" },
            ),
        );
    });
});

describe("computeEditDiff — context windows and gap collapsing", () => {
    test("collapses runs of unchanged lines outside the context window", () => {
        // 11 unchanged lines, 1 changed at the start; context=3 keeps lines 0-3
        // and the rest collapses to a gap.
        const oldLines = ["A", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10"];
        const newLines = ["B", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10"];
        const out = computeEditDiff(oldLines.join("\n"), newLines.join("\n"), {
            context: 3,
        });
        expect(out.segments).toEqual(
            segs(
                { type: "del", line: "A" },
                { type: "add", line: "B" },
                { type: "eq", line: "1" },
                { type: "eq", line: "2" },
                { type: "eq", line: "3" },
                { type: "gap", line: "… 7 unchanged lines" },
            ),
        );
    });

    test("singular gap message uses 'line' not 'lines'", () => {
        const oldLines = ["A", "1", "2", "3", "4"];
        const newLines = ["B", "1", "2", "3", "4"];
        const out = computeEditDiff(oldLines.join("\n"), newLines.join("\n"), {
            context: 3,
        });
        expect(out.segments.at(-1)).toEqual({
            type: "gap",
            line: "… 1 unchanged line",
        });
    });

    test("context=0 emits only the changed lines", () => {
        const oldStr = "a\nb\nc\nd\ne";
        const newStr = "a\nb\nX\nd\ne";
        const out = computeEditDiff(oldStr, newStr, { context: 0 });
        expect(out.segments).toEqual(
            segs(
                { type: "gap", line: "… 2 unchanged lines" },
                { type: "del", line: "c" },
                { type: "add", line: "X" },
                { type: "gap", line: "… 2 unchanged lines" },
            ),
        );
    });
});

describe("computeEditDiff — truncation", () => {
    test("truncates to maxLines when output exceeds budget", () => {
        const oldLines = Array.from({ length: 30 }, (_, i) => `old-${i}`);
        const newLines = Array.from({ length: 30 }, (_, i) => `new-${i}`);
        const out = computeEditDiff(oldLines.join("\n"), newLines.join("\n"), {
            maxLines: 6,
        });
        expect(out.truncated).toBe(true);
        expect(out.segments.length).toBe(6);
    });

    test("no truncation flag when within budget", () => {
        const out = computeEditDiff("a\nb", "a\nB", { maxLines: 20 });
        expect(out.truncated).toBe(false);
    });
});

describe("computeEditDiff — regression: shared-prefix duplication bug", () => {
    test("inserting one line in a long run does not produce huge -/+ blocks of duplicate context", () => {
        // Mirrors the user's cli.tsx case: identical leading context plus one
        // new line. Old behavior dumped both old_string and new_string in
        // full as -/+ — confirm the new diff doesn't.
        const shared = [
            "let resume = false;",
            "let resumeSessionId: string | null = null;",
            "let update = false;",
            "let prompt: string | null = null;",
        ];
        const tail = [
            "for (let i = 0; i < argv.length; i++) {",
            "    const a = argv[i];",
            '    if (a === "--resume") {',
        ];
        const oldStr = [...shared, ...tail].join("\n");
        const newStr = [...shared, "let mode: string | null = null;", ...tail].join("\n");
        const out = computeEditDiff(oldStr, newStr);
        const dels = out.segments.filter((s) => s.type === "del");
        const adds = out.segments.filter((s) => s.type === "add");
        expect(dels.length).toBe(0);
        expect(adds).toEqual([{ type: "add", line: "let mode: string | null = null;" }]);
    });
});

describe("computeEditDiff — counts, caps and word marks", () => {
    test("counts come from the whole diff, not the capped rows", () => {
        const oldLines = Array.from({ length: 30 }, (_, i) => `old-${i}`);
        const newLines = Array.from({ length: 34 }, (_, i) => `new-${i}`);
        const out = computeEditDiff(oldLines.join("\n"), newLines.join("\n"), { maxLines: 6 });
        expect(out.added).toBe(34);
        expect(out.removed).toBe(30);
        expect(out.hidden).toBe(64 - 6);
    });

    test("nothing hidden within the budget", () => {
        const out = computeEditDiff("a\nb", "a\nB");
        expect(out.hidden).toBe(0);
        expect(out.added).toBe(1);
        expect(out.removed).toBe(1);
    });

    test("the char cap cuts rows too, but always keeps one", () => {
        const big = "x".repeat(300);
        const out = computeEditDiff(`${big}1\n${big}2`, `${big}3\n${big}4`, {
            maxLines: 100,
            maxChars: 500,
        });
        expect(out.segments.length).toBe(1);
        expect(out.hidden).toBe(3);
        const one = computeEditDiff(`${"y".repeat(900)}`, "z", { maxChars: 10 });
        expect(one.segments.length).toBe(1);
    });

    test("a paired del/add line carries word spans", () => {
        const out = computeEditDiff("const a = 1;", "const a = 2;");
        expect(out.segments[0]?.spans?.filter((s) => s.changed).map((s) => s.text)).toEqual(["1"]);
        expect(out.segments[1]?.spans?.filter((s) => s.changed).map((s) => s.text)).toEqual(["2"]);
    });

    test("an unpaired line has no spans", () => {
        const out = computeEditDiff("a", "a\nb");
        expect(out.segments[1]).toEqual({ type: "add", line: "b" });
    });
});
