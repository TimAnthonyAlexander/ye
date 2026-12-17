import { describe, expect, test } from "bun:test";
import {
    bar,
    buildStatusParts,
    contextPct,
    displayModel,
    fitLine,
    formatBarUsd,
    type Line,
    layoutStatus,
    shortModel,
    type StatusInput,
    type StatusPart,
    statusCost,
} from "./statusLayout.ts";

const text = (line: Line): string => line.map((s) => s.text).join("");

const BASE: StatusInput = {
    mode: "AUTO",
    providerId: "dario",
    modelLabel: "Opus 5.5 (Subscription)",
    contextPct: 12,
    costUsd: 0.09,
    costIsApiEquivalent: true,
    branch: "main",
    dirty: true,
    cwd: "~/ye",
    streaming: false,
    queuedCount: 0,
    bgTaskCount: 0,
    monitorCount: 0,
    goalAge: null,
    update: null,
};

const lay = (width: number, over: Partial<StatusInput> = {}): readonly string[] =>
    layoutStatus(buildStatusParts({ ...BASE, ...over }), width).map(text);

describe("layoutStatus", () => {
    test.each<[number, readonly string[]]>([
        [200, ["AUTO · Opus 5.5 · dario · ctx 12% · ≈$0.09 API · ~/ye · main ●"]],
        [70, ["AUTO · Opus 5.5 · dario · ctx 12% · ≈$0.09 API · ~/ye · main ●"]],
        [60, ["AUTO · Opus 5.5 · dario · ctx 12% · ≈$0.09 API", "~/ye · main ●"]],
        [45, ["AUTO · Opus 5.5 · dario · ctx 12%", "~/ye · main ●"]],
        [30, ["AUTO · Opus 5.5 · dario · 12%", "~/ye · main ●"]],
        [20, ["AUTO · O5.5 · 12%", "~/ye · main ●"]],
        [13, ["A · O5.5", "~/ye · main ●"]],
        [12, ["A · O5.5", "main ●"]],
        [6, ["A · O5.5", "main ●"]],
        [5, ["A · O5.5", "●"]],
    ])("at %i columns", (width, expected) => {
        expect(lay(width)).toEqual(expected);
    });

    test("an active goal shows its age, then just the glyph", () => {
        expect(lay(200, { goalAge: "4m" })[0]).toContain("ctx 12% · ◎ goal 4m · ≈$0.09 API");
        expect(lay(30, { goalAge: "4m" })[0]).toContain("◎");
    });

    test("model and mode never drop, even past the width", () => {
        expect(lay(3)).toEqual(["A · O5.5", "●"]);
    });

    test("every line fits the width it was laid out for", () => {
        for (const width of [8, 15, 25, 40, 55, 80, 120]) {
            for (const line of lay(width, { queuedCount: 2, bgTaskCount: 1, streaming: true })) {
                if (width >= 8) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width);
            }
        }
    });

    test("a clean tree drops the branch rather than showing an empty dot", () => {
        expect(lay(3, { dirty: false })).toEqual(["A · O5.5"]);
        expect(lay(200, { dirty: false })[0]).toEndWith("· ~/ye · main");
    });

    test("no repository, no context window yet: the parts are simply absent", () => {
        expect(lay(200, { branch: null, contextPct: null, costUsd: null })).toEqual([
            "AUTO · Opus 5.5 · dario · ~/ye",
        ]);
    });

    test("the update notice shortens before it drops", () => {
        const update = { current: "3.9.0", latest: "3.9.1" };
        expect(lay(200, { update })[0]).toContain("update 3.9.0 → 3.9.1 (ye --update)");
        expect(lay(60, { update })[1]).toBe("~/ye · main ● · update 3.9.0 → 3.9.1 (ye --update)");
        expect(lay(44, { update })[1]).toBe("main ● · update 3.9.0 → 3.9.1 (ye --update)");
        expect(lay(30, { update })[1]).toBe("main ● · update 3.9.1");
    });
});

describe("fitLine", () => {
    const part = (
        id: string,
        priority: number,
        full: string,
        short: string | null,
    ): StatusPart => ({
        id,
        priority,
        row: 0,
        full: [{ text: full }],
        short: short === null ? null : [{ text: short }],
    });

    test("shortens from the lowest priority up before dropping anything", () => {
        const parts = [
            part("a", 90, "aaaa", "a"),
            part("b", 50, "bbbb", "b"),
            part("c", 10, "cccc", "c"),
        ];
        expect(text(fitLine(parts, 100))).toBe("aaaa · bbbb · cccc");
        expect(text(fitLine(parts, 15))).toBe("aaaa · bbbb · c");
        expect(text(fitLine(parts, 12))).toBe("aaaa · b · c");
        expect(text(fitLine(parts, 9))).toBe("a · b · c");
        expect(text(fitLine(parts, 5))).toBe("a · b");
        expect(text(fitLine(parts, 1))).toBe("a");
    });

    test("on a tie, the part further right goes first", () => {
        const parts = [part("a", 40, "aaaa", "a"), part("b", 40, "bbbb", "b")];
        expect(text(fitLine(parts, 10))).toBe("aaaa · b");
    });
});

describe("formatting", () => {
    test.each([
        ["Opus 5.5 (Subscription)", "O5.5"],
        ["Opus 5.5 · 1M (Subscription)", "O5.5"],
        ["Sonnet 5", "S5"],
        ["GPT-6.2 Sol", "G6.2"],
        ["gemini flash latest", "GFL"],
        ["claude-opus-4-8", "opus-4-8"],
        ["claude-opus-4-8[1m]", "opus-4-8"],
        ["anthropic/claude-sonnet-5", "sonnet-5"],
        ["deepseek-v4", "v4"],
        ["~google/gemini-flash-latest", "gemini-flash"],
        ["codex:gpt-5.5", "gpt-5.5"],
        ["gpt-5.5", "gpt-5.5"],
        ["qwen3:8b", "qwen3:8b"],
    ])("shortModel(%p) = %p", (label, short) => {
        expect(shortModel(label)).toBe(short);
    });

    test("displayModel drops the trailing provider note", () => {
        expect(displayModel("Opus 5.5 (Subscription)")).toBe("Opus 5.5");
        expect(displayModel("Opus 5.5")).toBe("Opus 5.5");
    });

    test.each([
        [0, "░░░░░░"],
        [12, "▓░░░░░"],
        [50, "▓▓▓░░░"],
        [100, "▓▓▓▓▓▓"],
        [140, "▓▓▓▓▓▓"],
    ])("bar(%p)", (pct, expected) => {
        expect(bar(pct, 6)).toBe(expected);
    });

    test.each([
        [0.004, "<$0.01"],
        [0.09, "$0.09"],
        [12.345, "$12.35"],
        [250.4, "$250"],
    ])("formatBarUsd(%p)", (n, expected) => {
        expect(formatBarUsd(n)).toBe(expected);
    });

    test("contextPct is of the compaction trigger, not the window", () => {
        expect(contextPct(50_000, 200_000, 0.5)).toBe(50);
        expect(contextPct(1, 0, 0.5)).toBeNull();
    });
});

describe("statusCost", () => {
    const cost = { usd: 0.01, apiEquivalentUsd: 0.42 };

    test.each<[string, boolean | undefined, number | null, boolean]>([
        ["openrouter", undefined, 0.01, false],
        ["openrouter", false, 0.01, false],
        ["dario", undefined, 0.42, true],
        ["dario", true, 0.42, true],
        ["dario", false, null, true],
        ["dario-openai", undefined, 0.42, true],
    ])("%s with showApiEquivalentCost=%p", (provider, show, usd, equivalent) => {
        expect(statusCost(provider, cost, show)).toEqual({
            costUsd: usd,
            costIsApiEquivalent: equivalent,
        });
    });
});
