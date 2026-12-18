import { describe, expect, test } from "bun:test";
import {
    SCANNER_CELLS,
    SCANNER_LIT,
    SCANNER_OFF,
    SCANNER_STEP_MS,
    scannerLevels,
    scannerLine,
    scannerPos,
} from "./scanner.ts";

const text = (elapsedMs: number, cells = SCANNER_CELLS): string =>
    scannerLine(elapsedMs, cells, "none", undefined, undefined)
        .map((s) => s.text)
        .join("");

describe("scanner", () => {
    test("the head bounces between both ends", () => {
        const positions = Array.from({ length: 16 }, (_, step) => scannerPos(step, 8));
        expect(positions).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1, 0, 1]);
    });

    test("a trail follows the head and folds back at the end", () => {
        expect(text(3 * SCANNER_STEP_MS)).toBe("▮▮▮▮⬝⬝⬝⬝");
        expect(scannerLevels(3 * SCANNER_STEP_MS, 8)).toEqual([0.3, 0.45, 0.65, 1, 0, 0, 0, 0]);
        expect(scannerLevels(8 * SCANNER_STEP_MS, 8)).toEqual([0, 0, 0, 0, 0, 0.3, 1, 0.65]);
    });

    test("is always as many cells wide as asked", () => {
        for (let ms = 0; ms < 3000; ms += 37) {
            expect(Bun.stringWidth(text(ms))).toBe(SCANNER_CELLS);
            expect(Bun.stringWidth(text(ms, 4))).toBe(4);
        }
    });

    test("fades from the fill on truecolor", () => {
        const cells = scannerLine(0, 4, "truecolor", "#ffffff", "#000000");
        expect(cells.map((c) => c.color)).toEqual(["#ffffff", "#383838", "#383838", "#383838"]);
    });

    test("without a known fill the steps are bold, plain and dim", () => {
        const cells = scannerLine(2 * SCANNER_STEP_MS, 4, "truecolor", "#7f9cf5", undefined);
        expect(cells).toEqual([
            { text: SCANNER_LIT, color: "#7f9cf5", dim: true },
            { text: SCANNER_LIT, color: "#7f9cf5", dim: false },
            { text: SCANNER_LIT, color: "#7f9cf5", bold: true },
            { text: SCANNER_OFF, color: "#7f9cf5", dim: true },
        ]);
    });
});
