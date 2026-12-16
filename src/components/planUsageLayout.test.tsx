import { describe, expect, test } from "bun:test";
import { parsePlanUsage, type PlanUsage, type SeatWindow } from "../dario/usage.ts";
import { renderFrame } from "../ui/renderFrame.ts";
import { formatResetIn, orderSeats, planUsageBlock, windowRole } from "./planUsageLayout.ts";
import { StatusBar } from "./statusBar.tsx";
import type { Line } from "./statusLayout.ts";

const NOW = 1_797_388_455_397;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const ANSI = new RegExp("\\u001b\\[[0-9;]*m", "g");
const plain = (s: string): string => s.replace(ANSI, "");
const text = (line: Line): string => line.map((s) => s.text).join("");

// The shape a real dario answered GET /usage with, trimmed to what Ye reads.
const seat = (alias: string, windows: readonly SeatWindow[], pace7d: number | null = null) => ({
    provider: "claude",
    alias,
    windows,
    limitReached: null,
    readingAgeMs: windows.length > 0 ? 12_750 : null,
    pace7d,
    pace7dReason: null,
});

const usageOf = (seats: readonly unknown[], lead: string | null = "work"): PlanUsage => {
    const parsed = parsePlanUsage({ seats, summary: { claude: { lead } } });
    if (parsed === null) throw new Error("unparsable fixture");
    return parsed;
};

const TWO = usageOf([
    seat("login", [
        { name: "5h", usedPercent: 3, resetAt: NOW + 3 * HOUR },
        { name: "7d", usedPercent: 99, resetAt: NOW + 50 * MIN },
    ]),
    seat(
        "work",
        [
            { name: "5h", usedPercent: 26, resetAt: NOW + 46 * MIN },
            { name: "7d", usedPercent: 76, resetAt: NOW + 3 * DAY + 9 * HOUR },
        ],
        -100,
    ),
]);

const block = (usage: PlanUsage | null, width: number): readonly string[] =>
    planUsageBlock(usage, "claude", width, NOW).map(text);

describe("planUsageBlock", () => {
    test("one aligned line per seat, the lead first", () => {
        expect(block(TWO, 100)).toEqual([
            "work   5h ▓░░░░ 26% ↺46m  ·  7d ▓▓▓▓░ 76% ↺3d",
            "login  5h ░░░░░  3% ↺3h   ·  7d ▓▓▓▓▓ 99% ↺50m",
        ]);
    });

    test("narrow: bars go first, then every window but the longest", () => {
        expect(block(TWO, 69)).toEqual([
            "work   5h 26% ↺46m · 7d 76% ↺3d",
            "login  5h  3% ↺3h  · 7d 99% ↺50m",
        ]);
        expect(block(TWO, 30)).toEqual(["work   7d 76% ↺3d", "login  7d 99% ↺50m"]);
    });

    test("the lead alias is in normal weight, the others dim", () => {
        const lines = planUsageBlock(TWO, "claude", 100, NOW);
        expect(lines[0]?.[0]?.dim).toBe(false);
        expect(lines[1]?.[0]?.dim).toBe(true);
    });

    test("a seat with no reading waits dim; an unmeasured window is left out", () => {
        const usage = usageOf([
            seat("work", [{ name: "7d", usedPercent: 40, resetAt: null }]),
            seat("spare", []),
        ]);
        expect(block(usage, 100)).toEqual(["work   7d ▓▓░░░ 40%", "spare  …"]);
    });

    test("a missing window leaves its column blank so the next one still lines up", () => {
        const usage = usageOf([
            seat("work", [
                { name: "5h", usedPercent: 10, resetAt: null },
                { name: "7d", usedPercent: 20, resetAt: null },
            ]),
            seat("b", [{ name: "7d", usedPercent: 30, resetAt: null }]),
        ]);
        const [a, b] = block(usage, 100);
        expect(a?.indexOf("7d")).toBe(b?.indexOf("7d"));
    });

    test("more than three seats: three lines and a pointer to /status", () => {
        const w = [{ name: "7d", usedPercent: 1, resetAt: null }];
        const usage = usageOf(["work", "b", "c", "d", "e"].map((a) => seat(a, w)));
        const lines = block(usage, 100);
        expect(lines).toHaveLength(4);
        expect(lines[3]).toBe("+2 more · /status");
    });

    test("no answer, or no seats of this provider: nothing", () => {
        expect(block(null, 100)).toEqual([]);
        expect(planUsageBlock(TWO, "codex", 100, NOW)).toEqual([]);
    });

    test("with no lead every seat keeps dario's order", () => {
        expect(orderSeats(usageOf([seat("a", []), seat("b", [])], null), "claude")).toHaveLength(2);
        expect(orderSeats(TWO, "claude")[0]?.alias).toBe("work");
    });
});

describe("windowRole", () => {
    const w = (name: string, usedPercent: number, resetIn: number | null): SeatWindow => ({
        name,
        usedPercent,
        resetAt: resetIn === null ? null : NOW + resetIn,
    });

    test.each<[string, SeatWindow, number | null, string | null]>([
        ["a quiet week stays dim", w("7d", 40, 3 * DAY), 10, null],
        ["burning the week with days left warns", w("7d", 60, 3 * DAY), -50, "warning"],
        ["burning the week on its last day does not", w("7d", 60, 20 * HOUR), -50, null],
        ["mild overpace does not warn", w("7d", 60, 3 * DAY), -20, null],
        ["90% with a day to go is danger", w("7d", 92, DAY), 0, "danger"],
        ["99% with 50 minutes left is just a week ending", w("7d", 99, 50 * MIN), -100, null],
        ["5h at 95% with 2h left is danger", w("5h", 95, 2 * HOUR), null, "danger"],
        ["5h at 95% with 30m left is not", w("5h", 95, 30 * MIN), null, null],
        ["5h ignores the weekly pace", w("5h", 50, 4 * HOUR), -100, null],
        ["an unknown reset counts as far away", w("7d", 95, null), null, "danger"],
    ])("%s", (_name, window, pace, role) => {
        expect(windowRole(window, pace, NOW)).toBe(role as ReturnType<typeof windowRole>);
    });
});

describe("formatResetIn", () => {
    test.each([
        [10_000, "1m"],
        [50 * MIN, "50m"],
        [3 * HOUR, "3h"],
        [23 * HOUR + 40 * MIN, "1d"],
        [3 * DAY + 9 * HOUR, "3d"],
        [-5_000, "1m"],
    ])("%p ms → %p", (ms, out) => {
        expect(formatResetIn(ms)).toBe(out);
    });
});

describe("StatusBar frame", () => {
    const frame = (columns: number): readonly string[] =>
        plain(
            renderFrame(
                <StatusBar
                    columns={columns}
                    mode="AUTO"
                    providerId="dario"
                    modelLabel="Opus 5.5 (Subscription)"
                    cwd="~/ye"
                    streaming={false}
                    contextPct={12}
                    costUsd={0.09}
                    costIsApiEquivalent
                    branch="main"
                    dirty
                    plan={{ provider: "claude", usage: TWO }}
                    now={NOW}
                />,
                columns,
            ),
        )
            .split("\n")
            .map((l) => l.trimEnd())
            .filter((l) => l.length > 0);

    test.each([60, 100, 200])("every line fits at %i columns", (columns) => {
        const lines = frame(columns);
        for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(columns);
        expect(lines[0]).toStartWith("AUTO · Opus 5.5 · dario");
    });

    test("60 columns: two status lines, then the seats without bars", () => {
        expect(frame(60)).toEqual([
            "AUTO · Opus 5.5 · dario · ctx 12% · ≈$0.09 API",
            "~/ye · main ●",
            "work   5h 26% ↺46m · 7d 76% ↺3d",
            "login  5h  3% ↺3h  · 7d 99% ↺50m",
        ]);
    });

    test("200 columns: one status line, then the seats with bars", () => {
        expect(frame(200)).toEqual([
            "AUTO · Opus 5.5 · dario · ctx 12% · ≈$0.09 API · ~/ye · main ●",
            "work   5h ▓░░░░ 26% ↺46m  ·  7d ▓▓▓▓░ 76% ↺3d",
            "login  5h ░░░░░  3% ↺3h   ·  7d ▓▓▓▓▓ 99% ↺50m",
        ]);
    });
});
