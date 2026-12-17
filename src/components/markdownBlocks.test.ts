import { describe, expect, test } from "bun:test";
import { cellWidth } from "../ui/textWidth.ts";
import {
    layoutTable,
    messageRows,
    parseInline,
    splitBlocks,
    wrapRuns,
    type Table,
} from "./markdownBlocks.ts";

describe("parseInline list markers", () => {
    const markers = (s: string): string[] =>
        parseInline(s)
            .filter((r) => r.marker === true)
            .map((r) => r.text);

    test("bullets and numbers at a line start are markers", () => {
        expect(markers("- one\n  * two\n+ three\n12. four\n3) five")).toEqual([
            "-",
            "*",
            "+",
            "12.",
            "3)",
        ]);
    });

    test("the text around a marker is kept whole", () => {
        expect(parseInline("  - **a** b")).toEqual([
            { text: "  ", bold: false, code: false },
            { text: "-", bold: false, code: false, marker: true },
            { text: " ", bold: false, code: false },
            { text: "a", bold: true, code: false },
            { text: " b", bold: false, code: false },
        ]);
    });

    test("dashes mid-line, rules and negative numbers are not markers", () => {
        expect(markers("a - b\n---\n-1 apples\n**bold**")).toEqual([]);
    });
});

const TABLE = [
    "| Phase | What | State |",
    "|---|:---:|--:|",
    "| 1 | Tola's side, `connect` | Done, **not committed** |",
    "| 2 | a\\|b | Not started |",
].join("\n");

const tableOf = (content: string): Table => {
    const block = splitBlocks(content).find((b) => b.kind === "table");
    if (block?.kind !== "table") throw new Error("no table");
    return block.table;
};

const plain = (lines: ReturnType<typeof layoutTable>): string[] =>
    (lines ?? []).map((line) => line.pieces.map((p) => p.text).join(""));

describe("splitBlocks", () => {
    test("text around a table", () => {
        const blocks = splitBlocks(`Here it is:\n${TABLE}\nPhase 1 is ready.`);
        expect(blocks.map((b) => b.kind)).toEqual(["text", "table", "text"]);
    });

    test("cells, alignment and escaped pipes", () => {
        const table = tableOf(TABLE);
        expect(table.header).toEqual(["Phase", "What", "State"]);
        expect(table.aligns).toEqual(["left", "center", "right"]);
        expect(table.rows[1]).toEqual(["2", "a|b", "Not started"]);
    });

    test("a pipe line without a separator stays text", () => {
        expect(splitBlocks("| not | a table |\nnext").map((b) => b.kind)).toEqual(["text"]);
    });

    test("short rows are padded to the header", () => {
        expect(tableOf("| a | b |\n|---|---|\n| 1 |").rows[0]).toEqual(["1", ""]);
    });
});

describe("layoutTable", () => {
    test("every line is the same width and fits, with no rules drawn", () => {
        const lines = plain(layoutTable(tableOf(TABLE), 80));
        expect(lines.some((l) => /[│─┌└]/.test(l))).toBe(false);
        const widths = new Set(lines.map(cellWidth));
        expect(widths.size).toBe(1);
        expect([...widths][0]!).toBeLessThanOrEqual(80);
    });

    test("markdown markers do not count toward width", () => {
        const lines = plain(layoutTable(tableOf(TABLE), 80));
        expect(lines.some((l) => l.includes("**"))).toBe(false);
        expect(lines.some((l) => l.includes("Done, not committed"))).toBe(true);
    });

    test("narrow terminals wrap cells instead of overflowing", () => {
        const lines = plain(layoutTable(tableOf(TABLE), 30));
        expect(lines.every((l) => cellWidth(l) <= 30)).toBe(true);
        expect(lines.length).toBeGreaterThan(3);
    });

    test("null when it cannot fit at all", () => {
        expect(layoutTable(tableOf(TABLE), 12)).toBeNull();
    });

    test("every cell, header included, follows its column's alignment", () => {
        const lines = plain(layoutTable(tableOf("| Name | N |\n|---|--:|\n| x | 1234 |"), 40));
        expect(lines).toEqual([" Name      N ", " x      1234 "]);
    });

    test("the header is marked and body rows alternate", () => {
        const lines = layoutTable(tableOf("| a |\n|---|\n| 1 |\n| 2 |\n| 3 |"), 40)!;
        expect(lines.map((l) => [l.header, l.stripe])).toEqual([
            [true, false],
            [false, false],
            [false, true],
            [false, false],
        ]);
    });
});

describe("wrapRuns", () => {
    const run = (text: string) => ({ text, bold: false, code: false });

    test("wraps at spaces and cuts long words", () => {
        const lines = wrapRuns([run("aa bb abcdefgh")], 5);
        expect(lines.map((l) => l.map((r) => r.text).join(""))).toEqual(["aa bb", "abcde", "fgh"]);
    });

    test("a character wider than the line does not loop", () => {
        expect(wrapRuns([run("日本")], 1).length).toBe(2);
    });
});

describe("messageRows", () => {
    test("counts a table's drawn lines", () => {
        const table = layoutTable(tableOf(TABLE), 78)!;
        expect(messageRows(TABLE, 78)).toBe(table.length);
    });
});
