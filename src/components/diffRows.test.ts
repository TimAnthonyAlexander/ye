import { describe, expect, test } from "bun:test";
import { paletteFor } from "../ui/theme.ts";
import { diffRows, hiddenRowsLabel } from "./diffRows.ts";
import { computeEditDiff } from "./editDiff.ts";

const truecolor = paletteFor("truecolor");
const ansi16 = paletteFor("ansi16");
const none = paletteFor("none");

const width = (row: readonly { readonly text: string }[]): number =>
    row.reduce((n, r) => n + Bun.stringWidth(r.text), 0);

describe("diffRows", () => {
    const diff = computeEditDiff("keep\nconst a = 1;", "keep\nconst a = 2;");

    test("changed rows span one block width: the longest line plus padding, not the terminal", () => {
        for (const depth of ["truecolor", "ansi16", "none"] as const) {
            const rows = diffRows(diff, 200, depth, paletteFor(depth));
            const changed = rows.filter((r) => r[0]?.text === "+ " || r[0]?.text === "- ");
            const widths = new Set(changed.map(width));
            expect(widths.size).toBe(1);
            expect([...widths][0]).toBeLessThan(40);
        }
    });

    test("a narrow terminal still caps the block", () => {
        for (const row of diffRows(diff, 8, "truecolor", truecolor)) {
            expect(width(row)).toBeLessThanOrEqual(8);
        }
    });

    test("context lines carry no background", () => {
        const ctx = diffRows(
            computeEditDiff("a\nb\nc", "a\nB\nc"),
            40,
            "truecolor",
            truecolor,
        ).filter((r) => r[0]?.text === "  ");
        expect(ctx.length).toBeGreaterThan(0);
        for (const row of ctx) for (const run of row) expect(run.backgroundColor).toBeUndefined();
    });

    test("truecolor tints the line and the changed word, keeping the text colour", () => {
        const [, del, add] = diffRows(diff, 40, "truecolor", truecolor);
        expect(del?.[0]).toEqual({ text: "- ", color: truecolor.danger });
        expect(add?.[0]).toEqual({ text: "+ ", color: truecolor.success });
        const changed = add?.find((r) => r.text === "2");
        expect(changed?.backgroundColor).toBe(truecolor.diffAddWord);
        expect(changed?.color).toBeUndefined();
        const rest = add?.find((r) => r.text === "const a = ");
        expect(rest?.backgroundColor).toBe(truecolor.diffAddBg);
        expect(del?.find((r) => r.text === "1")?.backgroundColor).toBe(truecolor.diffDelWord);
    });

    test("16 colours keep the red/green foreground and bold the changed word", () => {
        const [, del, add] = diffRows(diff, 40, "ansi16", ansi16);
        expect(add?.find((r) => r.text === "2")).toMatchObject({
            color: ansi16.success,
            bold: true,
        });
        expect(add?.find((r) => r.text === "const a = ")?.bold).toBeUndefined();
        expect(del?.find((r) => r.text === "1")).toMatchObject({
            color: ansi16.danger,
            bold: true,
        });
    });

    test("16 colours paint no background, which a light terminal would show as a bar", () => {
        for (const row of diffRows(diff, 40, "ansi16", ansi16)) {
            for (const run of row) expect(run.backgroundColor).toBeUndefined();
        }
    });

    test("wide characters are measured in cells", () => {
        const cjk = computeEditDiff("const 名前 = 1;", "const 名前 = 2;");
        const rows = diffRows(cjk, 200, "truecolor", truecolor);
        const changed = rows.filter((r) => r[0]?.text === "+ " || r[0]?.text === "- ");
        for (const row of changed)
            expect(width(row)).toBe(2 + Bun.stringWidth("const 名前 = 1;") + 2);
        const long = computeEditDiff(
            "日本語のテストの行がとても長い",
            "日本語のテストの行がとても短い",
        );
        for (const row of diffRows(long, 20, "truecolor", truecolor)) {
            expect(width(row)).toBeLessThanOrEqual(20);
        }
    });

    test("a cut never splits a surrogate pair", () => {
        const emoji = computeEditDiff("ab😀😀😀😀😀😀😀😀😀😀", "zz😀😀😀😀😀😀😀😀😀😀");
        for (const w of [5, 6, 7, 8, 12]) {
            for (const row of diffRows(emoji, w, "truecolor", truecolor)) {
                const text = row.map((r) => r.text).join("");
                expect(/[\ud800-\udfff]/u.test(text)).toBe(false);
                expect(width(row)).toBeLessThanOrEqual(w);
            }
        }
    });

    test("NO_COLOR keeps the markers and the bold", () => {
        const [, del, add] = diffRows(diff, 40, "none", none);
        expect(del?.[0]?.text).toBe("- ");
        expect(add?.[0]?.text).toBe("+ ");
        expect(add?.find((r) => r.text === "2")?.bold).toBe(true);
        expect(add?.some((r) => r.color !== undefined || r.backgroundColor !== undefined)).toBe(
            false,
        );
    });

    test("a long line is cut with an ellipsis inside the width", () => {
        const long = computeEditDiff("x", `y${"z".repeat(100)}`);
        const rows = diffRows(long, 30, "truecolor", truecolor);
        const add = rows[1]!;
        expect(width(add)).toBe(30);
        expect(add[add.length - 1]?.text).toBe("…");
    });

    test("tabs are expanded so padding stays aligned", () => {
        const tabbed = computeEditDiff("a", "\tb");
        const rows = diffRows(tabbed, 20, "truecolor", truecolor);
        const changed = rows.filter((r) => r[0]?.text === "+ " || r[0]?.text === "- ");
        expect(new Set(changed.map(width)).size).toBe(1);
        expect(rows[1]?.map((r) => r.text).join("")).toContain("    b");
    });
});

describe("hiddenRowsLabel", () => {
    test.each([
        [34, false, "… 34 more lines · ctrl+o"],
        [1, false, "… 1 more line · ctrl+o"],
        [34, true, "… 34 more lines"],
    ] as const)("%d verbose=%s", (n, verbose, expected) => {
        expect(hiddenRowsLabel(n, verbose)).toBe(expected);
    });
});
