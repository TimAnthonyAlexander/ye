import { describe, expect, test } from "bun:test";
import {
    cellsOf,
    lineAt,
    ordered,
    paintRange,
    restoreRows,
    rowSpan,
    selectedText,
    wordAt,
} from "./selection.ts";

const at = (row: number, col: number) => ({ row, col });

describe("cellsOf", () => {
    test("styling takes no cells", () => {
        expect(cellsOf("\x1b[1mab\x1b[22m\x1b[38;2;1;2;3mc\x1b[39m")).toEqual(["a", "b", "c"]);
    });

    test("a wide character takes two cells, the second empty", () => {
        expect(cellsOf("a漢b")).toEqual(["a", "漢", "", "b"]);
    });

    test("cursor moves at the end of a frame's last line take no cells", () => {
        expect(cellsOf("ab\x1b[2A\x1b[5G")).toEqual(["a", "b"]);
    });
});

describe("rowSpan", () => {
    const cells = cellsOf("a漢b");

    test("a span starting or ending inside a wide character takes it whole", () => {
        expect(rowSpan(cells, ordered(at(1, 3), at(1, 3)), 1)).toEqual([2, 3]);
        expect(rowSpan(cells, ordered(at(1, 1), at(1, 2)), 1)).toEqual([1, 3]);
    });

    test("middle rows are whole, rows outside are none", () => {
        const range = ordered(at(1, 3), at(3, 1));
        expect(rowSpan(cells, range, 2)).toEqual([1, 4]);
        expect(rowSpan(cells, range, 4)).toBeNull();
    });

    test("a span past the end of a short row stops at its text", () => {
        expect(rowSpan(cellsOf("ab"), ordered(at(1, 1), at(1, 40)), 1)).toEqual([1, 2]);
    });
});

describe("selectedText", () => {
    test("a backwards drag selects the same text", () => {
        const lines = ["  hello world"];
        expect(selectedText(lines, ordered(at(1, 9), at(1, 3)))).toBe("hello w");
    });

    test("reply indent and the panel bar are not copied; code keeps its own indent", () => {
        const lines = [" ┃ the question", "  if (x) {", "      y();", "  }"];
        expect(selectedText(lines, ordered(at(1, 1), at(4, 3)))).toBe(
            "the question\nif (x) {\n    y();\n}",
        );
    });

    test("a panel's half rows of fill are not copied", () => {
        const lines = [" ╻▄▄▄▄▄▄▄▄ ", " ┃ asked   ", " ╹▀▀▀▀▀▀▀▀ ", "   answer"];
        expect(selectedText(lines, ordered(at(1, 1), at(4, 9)))).toBe("asked\n\nanswer");
    });

    test("trailing spaces and empty rows at the end are dropped", () => {
        expect(selectedText(["ab   ", ""], ordered(at(1, 1), at(2, 5)))).toBe("ab");
    });
});

describe("wordAt", () => {
    const lines = ['  see src/ui/screen.ts:42, or "https://x.dev/a?b=1".'];

    test("a path is one word, and a trailing comma is not part of it", () => {
        expect(selectedText(lines, wordAt(lines, at(1, 10))!)).toBe("src/ui/screen.ts:42");
    });

    test("a URL stops at the quotes and the full stop", () => {
        expect(selectedText(lines, wordAt(lines, at(1, 36))!)).toBe("https://x.dev/a?b=1");
    });

    test("a click on a space selects nothing", () => {
        expect(wordAt(lines, at(1, 6))).toBeNull();
    });
});

describe("lineAt", () => {
    test("the row's text without the margin or the panel bar", () => {
        const lines = [" ┃ sent message   "];
        expect(selectedText(lines, lineAt(lines, at(1, 8))!)).toBe("sent message");
    });

    test("a panel's half row of fill selects nothing", () => {
        expect(lineAt([" ╻▄▄▄▄▄▄ "], at(1, 4))).toBeNull();
    });

    test("a blank row selects nothing", () => {
        expect(lineAt(["    "], at(1, 2))).toBeNull();
    });
});

describe("painting", () => {
    test("the range is drawn in reverse video from its first column", () => {
        const paint = paintRange(["abc", "def"], ordered(at(1, 2), at(2, 1)));
        expect(paint.rows).toEqual([1, 2]);
        expect(paint.sequence).toBe("\x1b[1;2H\x1b[0;7mbc\x1b[2;1H\x1b[0;7md");
    });

    test("restoring a row writes it as the frame has it, without cursor moves", () => {
        expect(restoreRows(["\x1b[1mab\x1b[22m\x1b[2A"], [1])).toBe(
            "\x1b[1;1H\x1b[0m\x1b[2K\x1b[1mab\x1b[22m",
        );
    });
});
