import { describe, expect, test } from "bun:test";
import type { SlashCommand } from "../commands/index.ts";
import { renderFrame } from "../ui/renderFrame.ts";
import { SlashPicker, windowStart } from "./slashPicker.tsx";

const ANSI = new RegExp("\\u001b\\[[0-9;]*m", "g");
const plain = (s: string): string => s.replace(ANSI, "");

const command = (name: string, description: string): SlashCommand => ({
    name,
    description,
    execute: () => ({ kind: "noop" }) as never,
});

describe("SlashPicker", () => {
    test.each([40, 80, 120])("draws one line per command at %i columns", (columns) => {
        const matches = [
            command("provider", "Show or switch the active LLM provider."),
            command(
                "project-init",
                "Set up a new project with Tim's defaults. Use this skill whenever the user says new project, init, scaffold or bootstrap, even when no stack is named.\nSecond line.",
            ),
        ];
        const lines = plain(renderFrame(<SlashPicker matches={matches} activeIndex={0} />, columns))
            .split("\n")
            .filter((l) => l.trim().length > 0);
        expect(lines).toHaveLength(3);
        expect(lines[0]).toStartWith("▸ /provider     · Show");
        expect(lines[1]).toStartWith("  /project-init · Set up");
        expect(lines[1]).not.toContain("Second line");
        for (const line of lines) expect(line.length).toBeLessThanOrEqual(columns);
    });
});

describe("windowStart", () => {
    test("does not scroll when everything fits", () => {
        expect(windowStart(3, 0, 5)).toBe(0);
        expect(windowStart(3, 2, 5)).toBe(0);
        expect(windowStart(5, 4, 5)).toBe(0);
    });

    test("keeps the selection at the top until it passes the midpoint", () => {
        expect(windowStart(10, 0, 5)).toBe(0);
        expect(windowStart(10, 1, 5)).toBe(0);
        expect(windowStart(10, 2, 5)).toBe(0);
    });

    test("centres the selection once scrolling starts", () => {
        expect(windowStart(10, 3, 5)).toBe(1);
        expect(windowStart(10, 5, 5)).toBe(3);
    });

    test("clamps to the last full window at the bottom", () => {
        expect(windowStart(10, 8, 5)).toBe(5);
        expect(windowStart(10, 9, 5)).toBe(5);
    });

    test("every index is reachable inside the window it produces", () => {
        const total = 21;
        const max = 5;
        for (let active = 0; active < total; active++) {
            const start = windowStart(total, active, max);
            expect(start).toBeGreaterThanOrEqual(0);
            expect(start + max).toBeLessThanOrEqual(total);
            expect(active).toBeGreaterThanOrEqual(start);
            expect(active).toBeLessThan(start + max);
        }
    });
});
