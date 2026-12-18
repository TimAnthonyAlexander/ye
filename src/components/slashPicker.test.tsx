import { describe, expect, test } from "bun:test";
import type { SlashCommand } from "../commands/index.ts";
import { renderFrame } from "../ui/renderFrame.ts";
import { Panel } from "./panel.tsx";
import {
    argumentHint,
    MAX_VISIBLE,
    nameParts,
    scrollThumb,
    shortDescription,
    SlashPicker,
    windowStart,
} from "./slashPicker.tsx";

const ANSI = new RegExp("\\u001b\\[[0-9;]*m", "g");
const plain = (s: string): string => s.replace(ANSI, "");

const command = (name: string, description: string, usage?: string): SlashCommand => ({
    name,
    description,
    ...(usage !== undefined ? { usage } : {}),
    execute: () => ({ kind: "noop" }) as never,
});

const MATCHES = [
    command("provider", "Show or switch the active LLM provider."),
    command(
        "project-init",
        "Set up a new project with Tim's defaults. Use this skill whenever the user says new project, init, scaffold or bootstrap, even when no stack is named.\nSecond line.",
    ),
    command("compact", "Summarize older history now.", "/compact [focus text]"),
];

// Drawn the way the input draws it: inside the composer panel.
const frame = (
    matches: readonly SlashCommand[],
    active: number,
    query: string,
    columns: number,
): readonly string[] =>
    plain(
        renderFrame(
            <Panel bar={undefined}>
                <SlashPicker matches={matches} activeIndex={active} query={query} />
            </Panel>,
            columns,
        ),
    )
        .split("\n")
        .map((l) => l.trimEnd())
        .filter((l) => l.replace(/[┃╻╹\s]/g, "").length > 0);

describe("SlashPicker", () => {
    test.each([40, 80, 120])("one line per command, in the panel, at %i columns", (columns) => {
        const lines = frame(MATCHES, 0, "", columns);
        expect(lines).toHaveLength(3);
        expect(lines[0]).toMatch(/^ ┃ \/provider\s+Show or/);
        expect(lines[1]).toMatch(/^ ┃ \/project-init\s+Set up/);
        if (columns >= 80) {
            expect(lines[0]).toEndWith("Show or switch the active LLM provider");
        }
        expect(lines[1]).not.toContain("Use this skill");
        expect(lines.join("\n")).not.toContain("Second line");
        for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(columns);
    });

    test("descriptions start in one column", () => {
        const lines = frame(MATCHES, 0, "", 80);
        expect(lines[0]?.indexOf("Show")).toBe(lines[2]?.indexOf("Summarize"));
    });

    test("only the current row shows its arguments", () => {
        expect(frame(MATCHES, 0, "", 80).join("\n")).not.toContain("[focus text]");
        expect(frame(MATCHES, 2, "", 80)[2]).toContain("Summarize older history now  [focus text]");
    });

    test("no key hints and no ↑/↓ count lines; a long list scrolls with a scrollbar", () => {
        const many = Array.from({ length: 20 }, (_, i) => command(`cmd${i}`, `Command ${i}.`));
        const lines = frame(many, 0, "", 60);
        expect(lines).toHaveLength(MAX_VISIBLE);
        expect(lines.join("\n")).not.toMatch(/more|Enter|Esc/);
        expect(lines[0]).toEndWith("┃");
        expect(lines.at(-1)).toEndWith("│");
    });
});

describe("nameParts", () => {
    test("the typed prefix is split off to be drawn in the accent colour", () => {
        expect(nameParts("compact", "com")).toEqual(["com", "pact"]);
        expect(nameParts("compact", "")).toEqual(["", "compact"]);
        expect(nameParts("Compact", "com")).toEqual(["Com", "pact"]);
        expect(nameParts("help", "x")).toEqual(["", "help"]);
    });
});

describe("shortDescription", () => {
    test.each([
        [
            "List available slash commands and keybindings.",
            "List available slash commands and keybindings",
        ],
        [
            "Clear the chat and start a fresh session. Old transcript is preserved on disk.",
            "Clear the chat and start a fresh session",
        ],
        [
            "Keep working until a condition holds: a separate model checks it.",
            "Keep working until a condition holds",
        ],
        ["Open the editor — or not", "Open the editor"],
        ["v1.2 release notes", "v1.2 release notes"],
        ["First line\nsecond line", "First line"],
    ])("%p → %p", (description, short) => {
        expect(shortDescription(description)).toBe(short);
    });
});

describe("argumentHint", () => {
    test("the usage's first line after the command name", () => {
        expect(argumentHint(command("compact", "", "/compact [focus text]"))).toBe("[focus text]");
        expect(argumentHint(command("mcp", "", "/mcp [reconnect]\nmore"))).toBe("[reconnect]");
    });

    test("none without usage, or with a usage that names no arguments", () => {
        expect(argumentHint(command("help", ""))).toBeNull();
        expect(argumentHint(command("help", "", "/help"))).toBeNull();
    });
});

describe("scrollThumb", () => {
    test("spans the rows in proportion to the list and moves with the window", () => {
        expect(scrollThumb(16, 0, 8)).toEqual({ from: 0, size: 4 });
        expect(scrollThumb(16, 8, 8)).toEqual({ from: 4, size: 4 });
        expect(scrollThumb(16, 4, 8)).toEqual({ from: 2, size: 4 });
    });

    test("never thinner than a row, and always inside the window", () => {
        for (let start = 0; start <= 92; start++) {
            const { from, size } = scrollThumb(100, start, 8);
            expect(size).toBe(1);
            expect(from).toBeGreaterThanOrEqual(0);
            expect(from + size).toBeLessThanOrEqual(8);
        }
        expect(scrollThumb(100, 92, 8).from).toBe(7);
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
