import { describe, expect, test } from "bun:test";
import {
    type ComposerInput,
    composerLine,
    contextPct,
    costLine,
    displayModel,
    fitLine,
    type FooterInput,
    formatBarUsd,
    type Line,
    placeLine,
    shortModel,
    type StatusPart,
    statusCost,
    updateLine,
} from "./statusLayout.ts";

const text = (line: Line): string => line.map((s) => s.text).join("");

const BASE: ComposerInput = {
    mode: "AUTO",
    providerId: "dario",
    modelLabel: "Opus 5.5 (Subscription)",
    contextPct: 12,
    streaming: false,
    queuedCount: 0,
    bgTaskCount: 0,
    monitorCount: 0,
    goalAge: null,
};

const BUSY: Partial<ComposerInput> = {
    streaming: true,
    queuedCount: 2,
    bgTaskCount: 1,
    goalAge: "4m",
};

const row = (width: number, over: Partial<ComposerInput> = {}): readonly [string, string] => {
    const { left, right } = composerLine({ ...BASE, ...over }, width);
    return [text(left), text(right)];
};

describe("composerLine", () => {
    test.each<[number, string, string]>([
        [100, "AUTO · Opus 5.5 · dario", "✢ working · ◎ goal 4m · +2 queued · 1 bg · ctx 12%"],
        [60, "AUTO · Opus 5.5 · dario", "✢ · ◎ goal 4m · +2 queued · ctx 12%"],
        [45, "AUTO · Opus 5.5 · dario", "✢ · ◎ · +2 · ctx 12%"],
        [35, "AUTO · Opus 5.5 · dario", "◎ · 12%"],
        [25, "AUTO · Opus 5.5 · dario", ""],
        [15, "AUTO · O5.5", ""],
        [8, "A · O5.5", ""],
    ])("at %i columns", (width, left, right) => {
        expect(row(width, BUSY)).toEqual([left, right]);
    });

    test("an idle conversation shows only the context on the right", () => {
        expect(row(100)).toEqual(["AUTO · Opus 5.5 · dario", "ctx 12%"]);
        expect(row(100, { contextPct: null })).toEqual(["AUTO · Opus 5.5 · dario", ""]);
    });

    test("both sides and the gap between them fit the width", () => {
        for (const width of [12, 20, 30, 45, 60, 100]) {
            const [left, right] = row(width, BUSY);
            const used = Bun.stringWidth(left) + (right === "" ? 0 : Bun.stringWidth(right) + 2);
            expect(used).toBeLessThanOrEqual(width);
        }
    });
});

describe("footer lines", () => {
    const FOOT: FooterInput = {
        cwd: "~/ye",
        branch: "main",
        dirty: true,
        costUsd: 0.54,
        costIsApiEquivalent: true,
        update: null,
    };

    test("the folder, the branch and a dot for uncommitted changes", () => {
        expect(text(placeLine(FOOT))).toBe("~/ye on main ●");
        expect(text(placeLine({ ...FOOT, dirty: false }))).toBe("~/ye on main");
        expect(text(placeLine({ ...FOOT, branch: null }))).toBe("~/ye");
    });

    test("the cost: approximate on a subscription, with no label, and quiet", () => {
        const line = costLine(FOOT);
        expect(line === null ? null : text(line)).toBe("≈$0.54");
        expect(line?.[0]).toMatchObject({ role: "muted", dim: true });
        const metered = costLine({ ...FOOT, costIsApiEquivalent: false });
        expect(metered === null ? null : text(metered)).toBe("$0.54");
        expect(costLine({ ...FOOT, costUsd: 0 })).toBeNull();
        expect(costLine({ ...FOOT, costUsd: null })).toBeNull();
    });

    test("an update waiting names the version and the command", () => {
        const line = updateLine({ ...FOOT, update: { current: "3.9.0", latest: "3.9.1" } });
        expect(line === null ? null : text(line)).toBe("update 3.9.1 · ye --update");
        expect(updateLine(FOOT)).toBeNull();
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
