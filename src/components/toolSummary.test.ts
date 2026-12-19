import { describe, expect, test } from "bun:test";
import {
    collapsedErrorLine,
    failureView,
    fitArgument,
    formatThought,
    resultSize,
    summarizeArgs,
    writeDiffStat,
} from "./toolSummary.ts";

describe("summarizeArgs", () => {
    const cwd = process.cwd();
    test.each([
        ["Bash", { command: "npm test" }, "npm test"],
        ["Bash", { command: "set -e\nnpm test" }, "set -e"],
        ["Bash", {}, ""],
        ["Bash", null, ""],
        ["Bash", "not an object", ""],
        ["Read", { path: `${cwd}/src/bar.ts` }, "src/bar.ts"],
        ["Read", {}, ""],
        ["Edit", { path: `${cwd}/src/bar.ts` }, "src/bar.ts"],
        ["Write", {}, ""],
        ["Glob", { pattern: "*.ts" }, "*.ts"],
        ["Grep", { pattern: "TODO" }, "TODO"],
        ["Grep", { pattern: "TODO", path: `${cwd}/src` }, "TODO in src"],
        ["WebSearch", { query: "bun test runner" }, '"bun test runner"'],
        ["WebSearch", {}, ""],
        ["WebFetch", { url: "https://example.com/docs/a?x=1" }, "example.com/docs/a?x=1"],
        ["WebFetch", { url: "https://example.com/" }, "example.com"],
        ["WebFetch", { url: "not a url" }, "not a url"],
        ["Monitor", { condition: "test -f done" }, "test -f done"],
        ["Monitor", { at: "15:30" }, "at 15:30"],
        ["AskUserQuestion", { question: "Choose one" }, "Choose one"],
        ["Task", { kind: "explore", prompt: "find bugs\nin detail" }, "explore: find bugs"],
        ["Task", { prompt: "find bugs" }, "find bugs"],
        ["Task", {}, ""],
        ["UnknownTool", { x: 1 }, ""],
    ] as const)("%s %j → %j", (name, args, expected) => {
        expect(summarizeArgs(name, args)).toBe(expected);
    });

    test("Write keeps a path outside the project", () => {
        expect(summarizeArgs("Write", { path: "/tmp/file.txt" }).length).toBeGreaterThan(0);
    });
});

describe("fitArgument", () => {
    test("measures a wide argument in cells", () => {
        const arg = "日本語のファイル名がとても長い場合のテスト.ts";
        const fitted = fitArgument(
            { name: "Read", arg, middle: false, leadWidth: 2, tailWidth: 11 },
            40,
        );
        expect(Bun.stringWidth(fitted)).toBeLessThanOrEqual(40 - 2 - 4 - 3 - 11);
        expect(fitted.endsWith("…")).toBe(true);
    });
    const parts = { name: "Read", arg: "src/components/toolCall.tsx", middle: false, leadWidth: 2 };
    test("fits whole when there is room", () => {
        expect(fitArgument({ ...parts, tailWidth: 12 }, 80)).toBe("src/components/toolCall.tsx");
    });
    test("cuts the argument, never the tail", () => {
        // 2 + 4 + 3 + 12 = 21 fixed, so 9 cells are left for the path.
        expect(fitArgument({ ...parts, tailWidth: 12 }, 30)).toBe("src/comp…");
    });
    test("drops an argument that would be a stub", () => {
        expect(fitArgument({ ...parts, tailWidth: 12 }, 24)).toBe("");
    });
    test("cuts a URL in the middle", () => {
        const out = fitArgument(
            {
                ...parts,
                name: "WebFetch",
                arg: "example.com/a/very/long/path/page",
                middle: true,
                tailWidth: 0,
            },
            35,
        );
        expect(out).toBe("example.com…/path/page");
    });
});

const ok = (value: unknown) => ({ ok: true as const, value });

describe("resultSize", () => {
    test.each([
        [
            "Read",
            {},
            ok('<read path="/a" lines="412" range="1-412">\n     1\tx'),
            "412 lines",
            "muted",
        ],
        ["Read", {}, ok('<read path="/a" lines="1" range="1-1">\n     1\tx'), "1 line", "muted"],
        ["Read", {}, ok('<read path="/a" lines="412" range="1-40">'), "40 of 412 lines", "muted"],
        [
            "Grep",
            {},
            ok('<grep exit_code="0">\nsrc/a.ts:1:x\nsrc/a.ts:9:y\nsrc/b.ts:3:z'),
            "3 hits · 2 files",
            "muted",
        ],
        ["Grep", {}, ok('<grep exit_code="0">\n12:x\n40:y'), "2 hits · 1 file", "muted"],
        ["Grep", {}, ok('<grep exit_code="1">'), "no hits", "muted"],
        [
            "Grep",
            { output_mode: "files_with_matches" },
            ok('<grep exit_code="0">\nsrc/a.ts\nsrc/b.ts'),
            "2 files",
            "muted",
        ],
        [
            "Grep",
            { output_mode: "count" },
            ok('<grep exit_code="0">\nsrc/a.ts:4\nsrc/b.ts:2'),
            "6 hits · 2 files",
            "muted",
        ],
        [
            "Grep",
            {},
            ok('<grep exit_code="0">\na:1:x\n… 5 more lines (pass offset: 1 for the next page)'),
            "1 hit · 1 file",
            "muted",
        ],
        ["Glob", {}, ok({ paths: ["/a", "/b"], truncated: false }), "2 files", "muted"],
        ["Glob", {}, ok('{"paths":["/a"],"truncated":true}'), "1 file+", "muted"],
        ["Glob", {}, ok("src/a.ts\nsrc/b.ts"), "2 files", "muted"],
        [
            "Glob",
            {},
            ok("src/a.ts\n… 41 more files (pass offset: 1 for the next page)"),
            "1 file · 41 more",
            "muted",
        ],
        ["Glob", {}, ok("No files found"), "no files", "muted"],
        [
            "WebSearch",
            {},
            ok("results from duckduckgo (browser)\n- [A](https://a)\n- [B](https://b)"),
            "2 results · duckduckgo (browser)",
            "muted",
        ],
        ["WebFetch", {}, ok("x".repeat(12 * 1024)), "12 KB", "muted"],
        ["WebFetch", {}, ok("short"), "5 B", "muted"],
        ["Bash", {}, ok('<bash exit_code="1" duration_ms="4">\nboom\n</bash>'), "exit 1", "danger"],
    ] as const)("%s → %s", (name, args, result, text, tone) => {
        expect(resultSize(name, args, result)).toEqual({ text, tone });
    });

    test.each([
        ["Bash", ok('<bash exit_code="0" duration_ms="4">\nok\n</bash>')],
        ["WebSearch", ok("an answer with no engine line")],
        ["Edit", ok("whatever")],
        ["Read", { ok: false as const, error: "file not found" }],
        ["Read", undefined],
    ] as const)("%s has no size", (name, result) => {
        expect(resultSize(name, {}, result)).toBeNull();
    });
});

describe("writeDiffStat", () => {
    test("reads the counts of a Write over an existing file", () => {
        expect(writeDiffStat(ok({ bytes: 10, added: 5, removed: 2 }))).toEqual({
            added: 5,
            removed: 2,
        });
        expect(writeDiffStat(ok('{"bytes":10,"added":0,"removed":3}'))).toEqual({
            added: 0,
            removed: 3,
        });
    });
    test("a new file has no stat", () => {
        expect(writeDiffStat(ok({ bytes: 10 }))).toBeNull();
        expect(writeDiffStat({ ok: false, error: "x" })).toBeNull();
    });
});

describe("failureView", () => {
    test.each([
        [undefined, "✗", "danger"],
        ["denied", "⊘", "warning"],
        ["blocked", "⊗", "warning"],
    ] as const)("%s → %s %s", (refusal, glyph, role) => {
        expect(failureView(refusal)).toEqual({ glyph, role });
    });
});

describe("collapsedErrorLine", () => {
    test.each([
        ["boom", 40, "boom"],
        ["Error: boom", 40, "boom"],
        ["first\nsecond", 40, "first · ctrl+o"],
        ["\n  first  \n", 40, "first"],
        ["x".repeat(50), 20, `${"x".repeat(10)}… · ctrl+o`],
        ["x".repeat(20), 20, "x".repeat(20)],
    ] as const)("%j at %d", (error, width, expected) => {
        expect(collapsedErrorLine(error, width)).toBe(expected);
    });
});

describe("formatThought", () => {
    test.each([
        [0, null],
        [999, null],
        [1000, "1s thought"],
        [5400, "5s thought"],
        [60_000, "1m thought"],
        [75_000, "1m 15s thought"],
    ] as const)("%d → %s", (ms, expected) => {
        expect(formatThought(ms)).toBe(expected);
    });
});
