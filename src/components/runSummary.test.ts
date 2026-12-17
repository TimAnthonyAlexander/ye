import { describe, expect, test } from "bun:test";
import { currentEntry, liveRunLine, runFailures, runSummary } from "./runSummary.ts";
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
        ["Read", 3, "3 reads"],
        ["Read", 1, "1 read"],
        ["Grep", 2, "2 searches"],
        ["Glob", 1, "1 glob"],
        ["Bash", 1, "1 command"],
        ["Bash", 2, "2 commands"],
        ["Edit", 2, "2 edits"],
        ["Write", 1, "1 write"],
        ["Task", 2, "2 agents"],
        ["TodoWrite", 1, "1 todo update"],
        ["WebSearch", 2, "2 web searches"],
        ["WebFetch", 1, "1 fetch"],
        ["Diagnostics", 1, "1 check"],
        ["BashOutput", 1, "1 output"],
        ["SomethingNew", 2, "2 SomethingNew calls"],
    ] as const)("%s ×%d → %s", (name, n, expected) => {
        expect(runSummary(many(name, n))).toBe(expected);
    });

    test("LSP lookups share one count", () => {
        expect(runSummary([call("Definition"), call("References"), call("SymbolSearch")])).toBe(
            "3 lookups",
        );
    });

    test("MCP calls count per tool under their display name", () => {
        expect(
            runSummary([
                ...many("mcp__tola__get_task", 10),
                ...many("mcp__tola__update_task", 1),
                call("Read"),
            ]),
        ).toBe("10 tola:get_task calls, 1 tola:update_task call, 1 read");
    });

    test("kinds keep first-seen order", () => {
        const entries = [
            call("Bash", {}, "done", "1"),
            call("Edit", {}, "done", "2"),
            call("Read", {}, "done", "3"),
            call("Edit", {}, "done", "4"),
        ];
        expect(runSummary(entries)).toBe("1 command, 2 edits, 1 read");
    });
});

describe("runFailures", () => {
    test("is empty when every call went through", () => {
        expect(runFailures([call("Read"), call("Edit")])).toBe("");
    });

    test("counts failures, denials and hook blocks apart", () => {
        const exit1 = { ok: true, value: '<bash exit_code="1" duration_ms="3">\n</bash>' } as const;
        const entries: ToolCallEntry[] = [
            { ...call("Edit", {}, "error", "1") },
            { ...call("Bash", {}, "done", "2"), result: exit1 },
            { ...call("Bash", {}, "error", "3"), refusal: "denied" },
            { ...call("Write", {}, "error", "4"), refusal: "blocked" },
        ];
        expect(runFailures(entries)).toBe("2 failed · 1 denied · 1 blocked");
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
            tail: "2 reads",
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
        expect(line.tail).toBe("1 search, 1 read");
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
        expect(line.tail).toBe("1 search, 1 read");
        expect(line.phrase).toMatch(/^Reading \/very.*…$/);
        expect(9 + line.phrase.length + 3 + line.tail.length).toBeLessThanOrEqual(60);
    });

    test("a narrow line drops the argument before the summary", () => {
        const entries = [
            call("Read", { path: "/x/a.ts" }, "done", "1"),
            call("Read", { path: "/some/long/path/b.ts" }, "running", "2"),
        ];
        const line = liveRunLine(entries, 30, 9);
        expect(line).toEqual({ phrase: "Reading…", tail: "2 reads" });
    });
});
