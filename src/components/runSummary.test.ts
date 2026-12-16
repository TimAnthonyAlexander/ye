import { describe, expect, test } from "bun:test";
import { currentEntry, liveRunLine, runSummary } from "./runSummary.ts";
import type { ToolCallEntry, ToolCallStatus } from "./toolCall.tsx";

const call = (
    name: string,
    args: unknown = {},
    status: ToolCallStatus = "done",
    id: string = name,
): ToolCallEntry => ({ id, name, args, status });

const many = (name: string, n: number): ToolCallEntry[] =>
    Array.from({ length: n }, (_, i) => call(name, {}, "done", `${name}${i}`));

describe("runSummary", () => {
    test.each([
        ["Read", 3, "Read 3 files"],
        ["Read", 1, "Read 1 file"],
        ["Grep", 2, "Searched 2 patterns"],
        ["Glob", 1, "Listed 1 pattern"],
        ["Bash", 1, "Ran 1 shell command"],
        ["Bash", 2, "Ran 2 shell commands"],
        ["WebSearch", 2, "Searched the web 2×"],
        ["WebSearch", 1, "Searched the web"],
        ["WebFetch", 1, "Fetched 1 page"],
        ["Diagnostics", 1, "Checked diagnostics"],
        ["BashOutput", 1, "Read 1 output"],
    ] as const)("%s ×%d → %s", (name, n, expected) => {
        expect(runSummary(many(name, n))).toBe(expected);
    });

    test("LSP lookups share one count", () => {
        expect(runSummary([call("Definition"), call("References"), call("SymbolSearch")])).toBe(
            "Looked up 3 symbols",
        );
    });

    test("outputs of shells and agents share one count", () => {
        expect(runSummary([call("BashOutput"), call("TaskOutput")])).toBe("Read 2 outputs");
    });

    test("MCP calls count per tool under their display name", () => {
        expect(
            runSummary([
                ...many("mcp__tola__get_task", 10),
                ...many("mcp__tola__search_tasks", 1),
                call("Read"),
            ]),
        ).toBe("Called tola:get_task 10× · called tola:search_tasks · read 1 file");
    });

    test("verbs keep first-seen order and only the first word is capitalised", () => {
        const entries = [
            call("Grep", {}, "done", "1"),
            call("Read", {}, "done", "2"),
            call("Grep", {}, "done", "3"),
            call("Bash", {}, "done", "4"),
            call("Read", {}, "done", "5"),
        ];
        expect(runSummary(entries)).toBe(
            "Searched 2 patterns · read 2 files · ran 1 shell command",
        );
    });
});

describe("liveRunLine", () => {
    test("names the running call and carries the run so far", () => {
        const entries = [
            call("Read", { path: "/x/a.ts" }, "done", "1"),
            call("Read", { path: "/x/b.ts" }, "running", "2"),
        ];
        expect(liveRunLine(entries, 80, 9)).toEqual({
            phrase: "Reading /x/b.ts…",
            tail: "Read 2 files",
        });
    });

    test("the running call wins over a newer finished one", () => {
        const entries = [
            call("Bash", { command: "bun test" }, "running", "1"),
            call("Read", { path: "/x/a.ts" }, "done", "2"),
        ];
        expect(currentEntry(entries).id).toBe("1");
        expect(liveRunLine(entries, 80, 9).phrase).toBe("Running bun test…");
    });

    test("a wide argument is cut in cells", () => {
        const entries = [
            call("Grep", { pattern: "x" }, "done", "1"),
            call(
                "Read",
                { path: "/日本語/ファイル名がとても長い場合のテストです.ts" },
                "running",
                "2",
            ),
        ];
        const line = liveRunLine(entries, 60, 2);
        expect(line.tail).toBe("Searched 1 pattern · read 1 file");
        expect(
            2 + Bun.stringWidth(line.phrase) + 3 + Bun.stringWidth(line.tail),
        ).toBeLessThanOrEqual(60);
        expect(line.phrase).toEndWith("……");
    });

    test("the argument is cut so the summary stays whole", () => {
        const entries = [
            call("Grep", { pattern: "x" }, "done", "1"),
            call("Read", { path: `/very/long/${"segment/".repeat(10)}file.ts` }, "running", "2"),
        ];
        const line = liveRunLine(entries, 60, 9);
        expect(line.tail).toBe("Searched 1 pattern · read 1 file");
        expect(line.phrase).toMatch(/^Reading \/very.*…$/);
        expect(9 + line.phrase.length + 3 + line.tail.length).toBeLessThanOrEqual(60);
    });

    test("a narrow line drops the argument before the summary", () => {
        const entries = [
            call("Read", { path: "/x/a.ts" }, "done", "1"),
            call("Read", { path: "/some/long/path/b.ts" }, "running", "2"),
        ];
        const line = liveRunLine(entries, 35, 9);
        expect(line).toEqual({ phrase: "Reading…", tail: "Read 2 files" });
    });
});
