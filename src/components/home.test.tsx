import { describe, expect, test } from "bun:test";
import { Box, Text } from "ink";
import type { SessionSummary } from "../storage/index.ts";
import { renderFrame } from "../ui/renderFrame.ts";
import { HeroInputFooter, HomeBelow, HomeHero, heroWidth, RecentList } from "./home.tsx";
import { Panel } from "./panel.tsx";
import { Screen } from "./screen.tsx";
import { WORDMARK_WIDTH } from "./wordmark.ts";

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

describe("the hero", () => {
    // Laid out as App lays it out: the mark above the input, the rest below it.
    const frame = (columns: number, rows: number): readonly string[] =>
        plain(
            renderFrame(
                <Screen
                    rows={rows - 1}
                    pane={<HomeHero />}
                    footer={null}
                    hero={{
                        width: heroWidth(columns),
                        below: (
                            <HomeBelow
                                cwd="~/ye"
                                branch="main"
                                recents={["a", "b", "c", "d", "e", "f"].map((id) =>
                                    session(id, LONG, "x"),
                                )}
                                recentsLoaded
                                tip="Type @ to mention a file."
                                version="5.0.0"
                                inputEmpty={false}
                                onResume={() => {}}
                            />
                        ),
                    }}
                >
                    <Panel bar={undefined} marginBottom={1}>
                        <Text>draft</Text>
                        <Box marginTop={1}>
                            <HeroInputFooter mode="AUTO" modelLabel="Opus 5.5" providerId="dario" />
                        </Box>
                    </Panel>
                </Screen>,
                columns,
            ),
        ).split("\n");

    test.each([
        [60, 24],
        [100, 30],
        [200, 50],
    ])("one centred column at %i×%i", (columns, rows) => {
        const lines = frame(columns, rows);
        if (process.env.SHOW_FRAME) console.log(lines.join("\n"));
        expect(lines.length).toBe(rows - 1);
        for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(columns);

        const width = heroWidth(columns);
        const left = Math.floor((columns - width) / 2);
        const draft = lines.findIndex((l) => l.includes("draft"));
        expect(lines[draft]!.indexOf("draft")).toBe(left + 2);
        expect(lines[draft + 2]).toContain("AUTO · Opus 5.5 · dario");

        const mark = lines.findIndex((l) => l.includes("██  ██"));
        expect(mark).toBeGreaterThan(0);
        expect(mark).toBeLessThan(draft);
        const markLeft = lines[mark]!.indexOf("█");
        expect(Math.abs(markLeft - (left + (width - WORDMARK_WIDTH) / 2))).toBeLessThanOrEqual(1);

        const hints = lines.find((l) => l.includes("~/ye · main"))!;
        expect(hints.indexOf("~/ye")).toBe(left);
        expect(hints.trimEnd().endsWith("/ commands")).toBe(true);
        expect(hints.trimEnd().length).toBe(left + width);
    });

    test("a short screen keeps the input and the mark and clips the recents", () => {
        const lines = frame(60, 24);
        expect(lines.some((l) => l.includes("draft"))).toBe(true);
        expect(lines.some((l) => l.includes("██  ██"))).toBe(true);
    });
});
