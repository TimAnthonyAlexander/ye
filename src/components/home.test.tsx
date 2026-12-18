import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { Box, render, Text } from "ink";
import type { SessionSummary } from "../storage/index.ts";
import { renderFrame } from "../ui/renderFrame.ts";
import { closedRecentsLabel, HomeBelow, HomeHero, heroWidth, RecentList } from "./home.tsx";
import { Panel, PANEL_CHROME_COLS } from "./panel.tsx";
import { ComposerStatus } from "./statusBar.tsx";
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

// Hands Ink one queued key per read, as patch-stdin does.
class KeyStdin extends EventEmitter {
    readonly isTTY = true;
    private queue: string[] = [];
    setRawMode(): this {
        return this;
    }
    setEncoding(): this {
        return this;
    }
    ref(): this {
        return this;
    }
    unref(): this {
        return this;
    }
    read(): string | null {
        return this.queue.shift() ?? null;
    }
    async press(key: string): Promise<void> {
        this.queue.push(key);
        this.emit("readable");
        await Bun.sleep(0);
    }
}

class FrameStdout extends EventEmitter {
    readonly isTTY = false;
    readonly columns = 80;
    frame = "";
    write(chunk: string): boolean {
        this.frame = chunk;
        return true;
    }
}

const DOWN = "\x1b[B";
const UP = "\x1b[A";

describe("the hero's recents", () => {
    const TITLES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"];

    const mount = (inputEmpty = true, resumed: string[] = []) => {
        const stdout = new FrameStdout();
        const stdin = new KeyStdin();
        const props = {
            cwd: "~/ye",
            branch: "main",
            recents: TITLES.map((t) => session(t.toLowerCase(), t, "x")),
            recentsLoaded: true,
            tip: "Type @ to mention a file.",
            version: "5.0.0",
            onResume: (id: string) => resumed.push(id),
        };
        const instance = render(<HomeBelow {...props} inputEmpty={inputEmpty} />, {
            stdout: stdout as unknown as NodeJS.WriteStream,
            stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true,
            patchConsole: false,
            exitOnCtrlC: false,
        });
        return {
            stdin,
            frame: () => plain(stdout.frame),
            rerender: (empty: boolean) =>
                instance.rerender(<HomeBelow {...props} inputEmpty={empty} />),
            unmount: () => {
                instance.unmount();
                instance.cleanup();
            },
        };
    };

    test("closed at first: one line with the count, no titles", () => {
        const home = mount();
        expect(home.frame()).toContain("   ↓ 7 recent sessions");
        expect(home.frame()).toContain("↓ recent");
        for (const t of TITLES) expect(home.frame()).not.toContain(t);
        home.unmount();
    });

    test("↓ opens the list on the newest session, ↑ off its top closes it", async () => {
        const home = mount();
        await home.stdin.press(DOWN);
        expect(home.frame()).toContain("Alpha");
        expect(home.frame()).toContain("Echo");
        expect(home.frame()).toContain("↓ load 2 more");
        expect(home.frame()).not.toContain("recent sessions");
        expect(home.frame()).toContain("↑↓ recent");
        await home.stdin.press(UP);
        expect(home.frame()).toContain("↓ 7 recent sessions");
        expect(home.frame()).not.toContain("Alpha");
        home.unmount();
    });

    test("Enter on an open list resumes the selected session", async () => {
        const resumed: string[] = [];
        const home = mount(true, resumed);
        await home.stdin.press(DOWN);
        await home.stdin.press(DOWN);
        await home.stdin.press("\r");
        expect(resumed).toEqual(["bravo"]);
        home.unmount();
    });

    test("typing in the composer closes it again", async () => {
        const home = mount();
        await home.stdin.press(DOWN);
        expect(home.frame()).toContain("Alpha");
        home.rerender(false);
        await Bun.sleep(0);
        expect(home.frame()).toContain("↓ 7 recent sessions");
        expect(home.frame()).not.toContain("Alpha");
        home.unmount();
    });

    test("one session reads in the singular", () => {
        expect(closedRecentsLabel(1)).toBe("   ↓ 1 recent session");
        expect(closedRecentsLabel(338)).toBe("   ↓ 338 recent sessions");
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
                            <ComposerStatus
                                width={heroWidth(columns) - PANEL_CHROME_COLS}
                                mode="AUTO"
                                modelLabel="Opus 5.5"
                                providerId="dario"
                                contextPct={null}
                                streaming={false}
                            />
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
        expect(lines[draft]!.indexOf("draft")).toBe(left + 3);
        expect(lines[draft + 2]).toContain("AUTO · Opus 5.5 · dario");

        const mark = lines.findIndex((l) => l.includes("██  ██"));
        expect(mark).toBeGreaterThan(0);
        expect(mark).toBeLessThan(draft);
        const markLeft = lines[mark]!.indexOf("█");
        expect(Math.abs(markLeft - (left + (width - WORDMARK_WIDTH) / 2))).toBeLessThanOrEqual(1);

        const hints = lines.find((l) => l.includes("~/ye · main"))!;
        const barCol = lines[draft]!.indexOf("┃");
        expect(barCol).toBe(left + 1);
        expect(hints.indexOf("~/ye")).toBe(barCol);
        expect(hints.trimEnd().endsWith("/ commands")).toBe(true);
        expect(hints.trimEnd().length).toBe(left + width - 1);
    });

    test("a short screen keeps the input and the mark and clips the recents", () => {
        const lines = frame(60, 24);
        expect(lines.some((l) => l.includes("draft"))).toBe(true);
        expect(lines.some((l) => l.includes("██  ██"))).toBe(true);
    });
});
