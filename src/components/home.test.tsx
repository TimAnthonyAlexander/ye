import { describe, expect, test } from "bun:test";
import type { SessionSummary } from "../storage/index.ts";
import { renderFrame } from "../ui/renderFrame.ts";
import { Home, RecentList } from "./home.tsx";

const ANSI = new RegExp("\\u001b\\[[0-9;]*m", "g");
const plain = (s: string): string => s.replace(ANSI, "");

const session = (id: string, title: string | null, preview: string): SessionSummary => ({
    sessionId: id,
    path: `/tmp/${id}.jsonl`,
    modifiedAt: "2026-08-27T15:43:00.000Z",
    preview,
    userMessageCount: 1,
    title,
});

const LONG = "Investigate intermittent binary crashes during tmux startup";

describe("RecentList", () => {
    test.each([40, 60, 120])("renders one line per row at %i columns", (columns) => {
        const visible = [
            session("a", LONG, "x"),
            session("b", "I'm Claude, an AI assistant made by Anthropic", "fix the flaky test"),
            session("c", "Short", "y"),
        ];
        const lines = plain(
            renderFrame(
                <RecentList
                    recentsLoaded
                    visible={visible}
                    selectedIndex={0}
                    hasMore={false}
                    totalCount={3}
                />,
                columns,
            ),
        )
            .split("\n")
            .filter((l) => l.trim().length > 0);
        expect(lines).toHaveLength(3);
        for (const line of lines) {
            expect(line.length).toBeLessThanOrEqual(columns);
            expect(line).toMatch(/^ [▸ ] \S.{11} \S/);
        }
        expect(lines[1]).toContain("Fix the flaky test");
    });

    test("truncates a long title with an ellipsis and keeps the stamp whole", () => {
        const out = plain(
            renderFrame(
                <RecentList
                    recentsLoaded
                    visible={[session("a", LONG, "x")]}
                    selectedIndex={-1}
                    hasMore={false}
                    totalCount={1}
                />,
                40,
            ),
        ).trimEnd();
        expect(out).toMatch(/^ {3}\d\d\/\d\d {2}\d\d:\d\d Investigate.*…$/);
    });
});

describe("Home", () => {
    const frame = (columns: number): readonly string[] =>
        plain(
            renderFrame(
                <Home
                    version="3.9.0"
                    username="tim"
                    cwd="~/ye"
                    providerId="dario"
                    model="Opus 5.5"
                    recents={["a", "b", "c", "d", "e", "f"].map((id) => session(id, LONG, "x"))}
                    recentsLoaded
                    tip="Type @ to mention a file."
                    inputEmpty={false}
                    onResume={() => {}}
                />,
                columns,
            ),
        ).split("\n");

    test.each([60, 100, 200])("left-aligned, borderless and short at %i columns", (columns) => {
        const lines = frame(columns);
        expect(lines.length).toBeLessThanOrEqual(16);
        for (const line of lines) {
            expect(Bun.stringWidth(line)).toBeLessThanOrEqual(columns);
            expect(line).not.toMatch(/[╭╮╰╯│]/);
        }
        const logo = lines.find((l) => l.includes("▙   ▟"));
        expect(logo).toStartWith("▙   ▟");
        expect(logo).toContain("Ye v3.9.0");
        expect(lines.some((l) => l.includes("dario · Opus 5.5"))).toBe(true);
        expect(lines.some((l) => l.startsWith("Tip: "))).toBe(true);
        expect(lines.some((l) => l.startsWith("Start typing"))).toBe(true);
    });
});
