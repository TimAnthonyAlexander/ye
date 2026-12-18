import { describe, expect, test } from "bun:test";
import { Box } from "ink";
import { advanceClock, AnimationClockProvider } from "../ui/clock.ts";
import { mountFrame, renderFrame } from "../ui/renderFrame.ts";
import { Chat, type ChatItem } from "./chat.tsx";
import { ToolCallView, type ToolCallEntry } from "./toolCall.tsx";

const ANSI = new RegExp("\\u001b\\[[0-9;]*m", "g");
const plain = (s: string): string => s.replace(ANSI, "");

const chat = (items: readonly ChatItem[], columns = 80, verbose = false): string[] =>
    plain(
        renderFrame(
            <Chat
                items={items}
                streamingText=""
                streaming={false}
                verbose={verbose}
                jumpToken={0}
                columns={columns}
                paneRows={200}
            />,
            columns,
        ),
    )
        .split("\n")
        .map((l) => l.trimEnd());

const tool = (id: string, name: string, args: unknown, extra: Partial<ToolCallEntry> = {}) =>
    ({ kind: "toolCall", entry: { id, name, args, status: "done", ...extra } }) as ChatItem;

const view = (entry: ToolCallEntry, columns: number, verbose = false): string[] =>
    plain(renderFrame(<ToolCallView entry={entry} verbose={verbose} />, columns))
        .split("\n")
        .map((l) => l.trimEnd())
        .filter((l) => l.length > 0);

describe("Chat spacing", () => {
    test("tool lines stack tight and prose gets a blank line before it", () => {
        const lines = chat(
            [
                { kind: "message", id: "u", role: "user", content: "go" },
                tool("1", "Bash", { command: "ls" }),
                tool("2", "Edit", { path: "/tmp/a.ts" }, { status: "error" }),
                { kind: "message", id: "a", role: "assistant", content: "done" },
            ],
            80,
            true,
        );
        const first = lines.findIndex((l) => l.includes("Bash · ls"));
        expect(lines[first + 1]).toContain("Edit · /tmp/a.ts");
        expect(lines[first + 2]).toBe("");
        expect(lines[first + 3]).toContain("done");
    });

    test("a reply committed a paragraph at a time reads as one reply", () => {
        const whole = chat([
            { kind: "message", id: "a", role: "assistant", content: "First.\n\nSecond.\n\nThird." },
        ]);
        const pieces = chat([
            { kind: "message", id: "a1", role: "assistant", content: "First." },
            { kind: "message", id: "a2", role: "assistant", content: "Second." },
            { kind: "message", id: "a3", role: "assistant", content: "Third." },
        ]);
        expect(pieces).toEqual(whole);
        expect(pieces.filter((l) => l.length > 0)).toEqual([
            "   First.",
            "   Second.",
            "   Third.",
        ]);
    });

    test("a short think folds into the next tool line", () => {
        const lines = chat([
            {
                kind: "thinking",
                id: "k",
                content: "hmm",
                status: "done",
                startedAt: 0,
                elapsedMs: 5200,
            },
            tool("1", "Bash", { command: "ls" }),
        ]);
        expect(lines.some((l) => l.includes("Thought"))).toBe(false);
        expect(lines.find((l) => l.includes("command"))).toContain("+ 1 command · 5s thought");
    });

    test("verbose shows the think and its text", () => {
        const lines = chat(
            [
                {
                    kind: "thinking",
                    id: "k",
                    content: "weighing options",
                    status: "done",
                    startedAt: 0,
                    elapsedMs: 300,
                },
                tool("1", "Bash", { command: "ls" }),
            ],
            80,
            true,
        );
        expect(lines.some((l) => l.includes("✻ Thought"))).toBe(true);
        expect(lines.some((l) => l.includes("Thought for 0s"))).toBe(false);
        expect(lines.some((l) => l.includes("weighing options"))).toBe(true);
    });
});

const think = (id: string, elapsedMs: number): ChatItem => ({
    kind: "thinking",
    id,
    content: "hmm",
    status: "done",
    startedAt: 0,
    elapsedMs,
});

describe("Chat alignment", () => {
    // The pane is a fixed-height box, as Screen gives it.
    const pane = (items: readonly ChatItem[], paneRows: number): string[] =>
        plain(
            renderFrame(
                <Box height={paneRows} flexDirection="column">
                    <Chat
                        items={items}
                        streamingText=""
                        streaming={false}
                        verbose={false}
                        jumpToken={0}
                        columns={60}
                        paneRows={paneRows}
                    />
                </Box>,
                60,
            ),
        )
            .split("\n")
            .map((l) => l.trimEnd());

    const reply = (id: string, content: string): ChatItem => ({
        kind: "message",
        id,
        role: "assistant",
        content,
    });

    test("a conversation shorter than the pane starts at the top", () => {
        const lines = pane([reply("a", "hello")], 10);
        expect(lines[0]).toBe("   hello");
    });

    test("one taller than the pane keeps the newest output at the bottom", () => {
        const items = Array.from({ length: 12 }, (_, i) => reply(`a${i}`, `line ${i}`));
        const lines = pane(items, 10);
        expect(lines.filter((l) => l.length > 0).at(-1)).toBe("   line 11");
        expect(lines.some((l) => l.includes("line 0"))).toBe(false);
    });
});

describe("Chat runs", () => {
    const run: ChatItem[] = [
        { kind: "message", id: "u", role: "user", content: "go" },
        think("k1", 3000),
        tool("1", "Read", { path: "/x/a.ts" }),
        think("k2", 4000),
        tool("2", "Grep", { pattern: "foo" }),
        tool("3", "Read", { path: "/x/b.ts" }),
        tool("4", "Edit", { path: "/x/a.ts" }, { status: "error" }),
    ];

    // Transcript lines sit one column in; the sent message is a panel.
    const lineRows = (lines: readonly string[]): readonly string[] =>
        lines.filter((l) => l.length > 0 && !/^ [┃╻╹]/.test(l));

    test("a finished run is one line with its thinking summed", () => {
        expect(lineRows(chat(run))).toEqual([
            "   + 2 reads, 1 search · 7s thought · ctrl+o",
            "   ✗ Edit · /x/a.ts",
        ]);
    });

    test("a failure joins the run once the model moves on", () => {
        expect(lineRows(chat([...run, tool("5", "Edit", { path: "/x/a.ts" })]))).toEqual([
            "   + 2 reads, 1 search, 2 edits · 1 failed · 7s thought · ctrl+o",
        ]);
    });

    test("Ctrl+O expands the run into its calls", () => {
        const lines = chat(run, 80, true);
        expect(lines.some((l) => l.startsWith("   ✓ Read · /x/a.ts"))).toBe(true);
        expect(lines.some((l) => l.startsWith("   ✓ Grep · foo"))).toBe(true);
        expect(lines.some((l) => l.includes("2 reads"))).toBe(false);
    });

    test("a run in progress names the running call", () => {
        const items: ChatItem[] = [
            tool("1", "Read", { path: "/x/a.ts" }),
            tool("2", "Bash", { command: "bun test" }, { status: "running" }),
        ];
        const lines = plain(
            renderFrame(
                <Chat
                    items={items}
                    streamingText=""
                    streaming={true}
                    verbose={false}
                    jumpToken={0}
                    columns={80}
                    paneRows={200}
                />,
                80,
            ),
        )
            .split("\n")
            .filter((l) => l.trim().length > 0);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/^ {3}. Running bun test… · 1 read, 1 command$/);
    });

    test("a summary is cut to the width", () => {
        const items: ChatItem[] = [
            tool("1", "Read", {}),
            tool("2", "Grep", {}),
            tool("3", "Glob", {}),
            tool("4", "Bash", {}),
            tool("5", "WebFetch", {}),
        ];
        const lines = chat(items, 40).filter((l) => l.length > 0);
        expect(lines).toHaveLength(1);
        expect(lines[0]!.length).toBeLessThanOrEqual(40);
        expect(lines[0]).toEndWith("… · ctrl+o");
    });
});

describe("ToolCallView", () => {
    test("the argument is cut so the size stays on one line", () => {
        const lines = view(
            {
                id: "1",
                name: "Read",
                args: { path: `/very/long/${"segment/".repeat(10)}file.ts` },
                status: "done",
                result: { ok: true, value: '<read path="/x" lines="412" range="1-412">' },
            },
            50,
        );
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/^✓ Read · \/very.*… · 412 lines$/);
        expect(lines[0]!.length).toBeLessThanOrEqual(50);
    });

    test.each([
        [undefined, "✗"],
        ["denied", "⊘"],
        ["blocked", "⊗"],
    ] as const)("a %s failure is one header and one error line with %s", (refusal, glyph) => {
        const lines = view(
            {
                id: "1",
                name: "Bash",
                args: { command: "rm -rf build" },
                status: "error",
                result: { ok: false, error: `${"reason ".repeat(30)}\nsecond line` },
                ...(refusal !== undefined ? { refusal } : {}),
            },
            60,
        );
        expect(lines).toHaveLength(2);
        expect(lines[0]).toBe(`${glyph} Bash · rm -rf build`);
        expect(lines[1]).toEndWith("… · ctrl+o");
        expect(lines[1]!.length).toBeLessThanOrEqual(60);
    });

    test("an Edit shows +N −M, and its diff only in verbose", () => {
        const oldStr = Array.from({ length: 30 }, (_, i) => `old line ${i}`).join("\n");
        const newStr = Array.from({ length: 30 }, (_, i) => `new line ${i}`).join("\n");
        const entry: ToolCallEntry = {
            id: "1",
            name: "Edit",
            args: { path: "/tmp/a.ts", old_string: oldStr, new_string: newStr },
            status: "done",
            result: { ok: true, value: "ok" },
        };
        expect(view(entry, 80)).toEqual(["✓ Edit · /tmp/a.ts  +30 −30"]);
        const verbose = view(entry, 80, true);
        expect(verbose.some((l) => l.includes("more lines"))).toBe(false);
        expect(verbose.filter((l) => l.startsWith("- old line")).length).toBe(30);
    });

    test("a CJK argument is cut in cells and the line stays one row", () => {
        const lines = view(
            {
                id: "1",
                name: "Read",
                args: {
                    path: "/tmp/日本語のファイル名がとても長い場合のテスト/日本語のファイル.ts",
                },
                status: "done",
                result: { ok: true, value: '<read path="x" lines="10" range="1-10">' },
            },
            40,
        );
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/^✓ Read · .*… · 10 lines$/);
        expect(Bun.stringWidth(lines[0]!)).toBeLessThanOrEqual(40);
    });

    test("a replace_all Edit counts every occurrence it replaced", () => {
        const lines = view(
            {
                id: "1",
                name: "Edit",
                args: {
                    path: "/tmp/a.ts",
                    old_string: "foo",
                    new_string: "bar",
                    replace_all: true,
                },
                status: "done",
                result: { ok: true, value: '<edit replacements="12" line="3">\n     3\tbar' },
            },
            80,
        );
        expect(lines[0]).toEndWith("+12 −12");
    });

    test("a running call past 1000s keeps its line on one row", async () => {
        const realNow = Date.now;
        const start = realNow();
        let offset = 0;
        Date.now = () => start + offset;
        try {
            const mounted = mountFrame(
                <AnimationClockProvider>
                    <ToolCallView
                        entry={{
                            id: "1",
                            name: "Bash",
                            args: { command: `sleep 5000 && ${"echo done; ".repeat(10)}` },
                            status: "running",
                        }}
                        verbose={false}
                    />
                </AnimationClockProvider>,
                60,
            );
            await Bun.sleep(0);
            offset = 12_345_000;
            advanceClock();
            await Bun.sleep(0);
            const lines = plain(mounted.frame())
                .split("\n")
                .map((l) => l.trimEnd())
                .filter((l) => l.length > 0);
            mounted.unmount();
            expect(lines).toHaveLength(1);
            expect(lines[0]).toContain("(12345s) Bash · sleep");
            expect(Bun.stringWidth(lines[0]!)).toBeLessThanOrEqual(60);
        } finally {
            Date.now = realNow;
        }
    });

    test("a Write over an existing file shows its stat", () => {
        const lines = view(
            {
                id: "1",
                name: "Write",
                args: { path: "/tmp/a.ts", content: "x" },
                status: "done",
                result: { ok: true, value: { bytes: 1, added: 5, removed: 2 } },
            },
            80,
        );
        expect(lines[0]).toEndWith("+5 −2");
    });

    test("a non-zero Bash exit is shown", () => {
        const lines = view(
            {
                id: "1",
                name: "Bash",
                args: { command: "false" },
                status: "done",
                result: { ok: true, value: '<bash exit_code="1" duration_ms="3">\n</bash>' },
            },
            80,
        );
        expect(lines[0]).toBe("✓ Bash · false · exit 1");
    });
});
