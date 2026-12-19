import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../../config/index.ts";
import type { Provider } from "../../providers/index.ts";
import type { ToolContext } from "../types.ts";
import { GrepTool, displayPaths, identifierOf, pageLines } from "./index.ts";

const stubProvider: Provider = {
    id: "stub",
    capabilities: { promptCache: false, toolUse: true, vision: false, serverSideWebSearch: false },
    async *stream() {
        // no-op
    },
    async getContextSize() {
        return 100_000;
    },
};

const stubConfig: Config = {
    defaultProvider: "stub",
    providers: { stub: { baseUrl: "https://example.test", apiKeyEnv: "STUB_KEY" } },
    defaultModel: { provider: "stub", model: "stub-model" },
};

let workDir: string;

const makeCtx = (overrides: Partial<ToolContext> = {}): ToolContext => ({
    cwd: workDir,
    signal: new AbortController().signal,
    sessionId: "grep-test-session",
    projectId: "grep-test-project",
    turnIndex: 0,
    turnState: { readFiles: new Map(), todos: [] },
    provider: stubProvider,
    config: stubConfig,
    activeModel: "stub-model",
    headless: false,
    log: () => {},
    ...overrides,
});

beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "ye-grep-test-"));
});

afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
});

describe("GrepTool", () => {
    test("G1 returns a string value (not an object)", async () => {
        const fixture = join(workDir, "f.txt");
        await writeFile(fixture, "needle\n", "utf8");
        const r = await GrepTool.execute({ pattern: "needle", path: workDir }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok) expect(typeof r.value).toBe("string");
    });

    test("G1b case_insensitive and multiline reach ripgrep", async () => {
        const fixture = join(workDir, "f.txt");
        await writeFile(fixture, "NEEDLE\nalpha\nbeta\n", "utf8");

        const sensitive = await GrepTool.execute({ pattern: "needle", path: workDir }, makeCtx());
        expect(sensitive.ok && (sensitive.value as string)).toContain('exit_code="1"');

        const insensitive = await GrepTool.execute(
            { pattern: "needle", path: workDir, case_insensitive: true },
            makeCtx(),
        );
        expect(insensitive.ok && (insensitive.value as string)).toContain("NEEDLE");

        const across = await GrepTool.execute(
            { pattern: "alpha\\nbeta", path: workDir, multiline: true },
            makeCtx(),
        );
        expect(across.ok && (across.value as string)).toContain("alpha");
    });

    test("G2 success with matches: header is exit_code 0 and body has the match line", async () => {
        const fixture = join(workDir, "f.txt");
        await writeFile(fixture, "alpha\nneedle\ngamma\n", "utf8");
        const r = await GrepTool.execute({ pattern: "needle", path: workDir }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            expect(r.value.split("\n")[0]).toBe('<grep exit_code="0">');
            expect(r.value).toContain("needle");
        }
    });

    test("G3 no matches: exit_code 1, said in words, and what was tried", async () => {
        const fixture = join(workDir, "f.txt");
        await writeFile(fixture, "alpha\nbeta\n", "utf8");
        const r = await GrepTool.execute({ pattern: "absent", path: workDir }, makeCtx());
        expect(r).toEqual({
            ok: true,
            value: [
                '<grep exit_code="1">',
                "No matches for `absent` in the working directory.",
                "No match either: with case_insensitive.",
            ].join("\n"),
        });
    });

    test("G3b a guessed declaration misses, and the identifier alone shows the real line", async () => {
        await mkdir(join(workDir, "src"));
        await writeFile(
            join(workDir, "src", "a.ts"),
            "export const applyArgAliases = () => 1;\n",
            "utf8",
        );
        const r = await GrepTool.execute(
            { pattern: "export function applyArgAliases", path: join(workDir, "src") },
            makeCtx(),
        );
        expect(r.ok).toBe(true);
        const text = r.ok ? (r.value as string) : "";
        expect(text).toContain("No matches for `export function applyArgAliases` in src.");
        expect(text).toContain("Retried `applyArgAliases` alone (any case), which matches:");
        expect(text).toContain("  src/a.ts:1:export const applyArgAliases = () => 1;");
    });

    test("G3c a filter that excludes the file is named, and so is a wrong case", async () => {
        await writeFile(join(workDir, "a.ts"), "const Needle = 1;\n", "utf8");
        const r = await GrepTool.execute(
            { pattern: "needle", path: workDir, glob: "*.tsx" },
            makeCtx(),
        );
        const text = r.ok ? (r.value as string) : "";
        expect(text).toContain("No matches for `needle` in the working directory (glob *.tsx).");
        expect(text).toContain("No match either: with case_insensitive; without the glob filter.");

        const cased = await GrepTool.execute({ pattern: "needle", path: workDir }, makeCtx());
        expect(cased.ok && (cased.value as string)).toContain(
            "Retried with case_insensitive, which matches:\n  a.ts:1:const Needle = 1;",
        );
    });

    test("G3d a pattern with \\n but no multiline says which of our params fixes it", async () => {
        await writeFile(join(workDir, "a.ts"), "alpha\nbeta\n", "utf8");
        const r = await GrepTool.execute({ pattern: "alpha\\nbeta", path: workDir }, makeCtx());
        expect(r).toEqual({
            ok: false,
            error: "The pattern contains \\n, which can only match across lines: pass multiline: true.",
        });
        const escaped = await GrepTool.execute({ pattern: "a\\\\nb", path: workDir }, makeCtx());
        expect(escaped.ok).toBe(true);
    });

    test("G7 paths come back relative to the working directory, like Glob's", async () => {
        await mkdir(join(workDir, "src", "deep"), { recursive: true });
        await writeFile(join(workDir, "src", "deep", "x.ts"), "needle\n", "utf8");
        for (const path of [undefined, workDir, join(workDir, "src"), "src"]) {
            const r = await GrepTool.execute(
                { pattern: "needle", ...(path === undefined ? {} : { path }) },
                makeCtx(),
            );
            expect(r).toEqual({ ok: true, value: '<grep exit_code="0">\nsrc/deep/x.ts:1:needle' });
        }
        const files = await GrepTool.execute(
            { pattern: "needle", path: "src", output_mode: "files_with_matches" },
            makeCtx(),
        );
        expect(files).toEqual({ ok: true, value: '<grep exit_code="0">\nsrc/deep/x.ts' });
    });

    test("G8 a missing path says what was probably meant", async () => {
        await mkdir(join(workDir, "tools"));
        const r = await GrepTool.execute({ pattern: "x", path: "tool" }, makeCtx());
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain("tools");
    });

    test("G9 an offset past the end is an error, not an empty success", async () => {
        await writeFile(join(workDir, "a.ts"), "hit\nhit\n", "utf8");
        const r = await GrepTool.execute({ pattern: "hit", path: workDir, offset: 5 }, makeCtx());
        expect(r).toEqual({
            ok: false,
            error: "offset 5 is past the end: the search has 2 lines of output.",
        });
    });

    test("G11 a broken regex and an unknown type say how to fix them in this tool's terms", async () => {
        await writeFile(join(workDir, "a.ts"), "foo(1)\n", "utf8");
        const regex = await GrepTool.execute({ pattern: "foo(", path: workDir }, makeCtx());
        expect(!regex.ok && regex.error).toContain("put a backslash before it");
        const type = await GrepTool.execute(
            { pattern: "foo", path: workDir, type: "typescriptx" },
            makeCtx(),
        );
        expect(!type.ok && type.error).toContain("use `glob` instead");
    });

    test("G10 a pattern starting with a dash is a pattern, not a flag", async () => {
        await writeFile(join(workDir, "a.ts"), "x --force y\n", "utf8");
        const r = await GrepTool.execute({ pattern: "--force", path: workDir }, makeCtx());
        expect(r).toEqual({ ok: true, value: '<grep exit_code="0">\na.ts:1:x --force y' });
    });

    test("G4 preserves backslashes byte-for-byte (the regression case)", async () => {
        // File contains: const re = /\\/g;
        const fixture = join(workDir, "code.ts");
        await writeFile(fixture, "const re = /\\\\/g;\n", "utf8");
        const r = await GrepTool.execute({ pattern: "const re", path: workDir }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            expect(r.value).toContain("/\\\\/g");
            expect(r.value).not.toContain("/\\\\\\\\/g");
        }
    });

    test("G5 preserves real newlines (not escape sequences)", async () => {
        const fixture = join(workDir, "multi.txt");
        await writeFile(fixture, "hit-1\nmiss\nhit-2\nhit-3\n", "utf8");
        const r = await GrepTool.execute({ pattern: "hit", path: workDir }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            expect(r.value).not.toContain("\\n");
            const lines = r.value.split("\n");
            expect(lines.length).toBeGreaterThanOrEqual(4); // header + 3 hit lines
        }
    });

    test("G6 preserves backticks byte-for-byte", async () => {
        const fixture = join(workDir, "tick.txt");
        await writeFile(fixture, "wrap `hi` here\n", "utf8");
        const r = await GrepTool.execute({ pattern: "wrap", path: workDir }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            expect(r.value).toContain("`hi`");
        }
    });
});

describe("identifierOf", () => {
    test("I1 the longest identifier, escapes dropped, never the whole pattern", () => {
        expect(identifierOf("export function applyArgAliases")).toBe("applyArgAliases");
        expect(identifierOf("\\bfooBar\\(")).toBe("fooBar");
        expect(identifierOf("applyArgAliases")).toBeNull();
        expect(identifierOf("a b c")).toBeNull();
    });

    test("I2 keywords are skipped, so a short name next to them is the one retried", () => {
        expect(identifierOf("export function add")).toBe("add");
        expect(identifierOf("class Foo extends Bar")).toBe("Foo");
        expect(identifierOf("export function")).toBeNull();
    });
});

describe("displayPaths", () => {
    test("D1 inside the working directory, relative; under home, ~/; elsewhere, as is", () => {
        expect(displayPaths("/p/src/a.ts:1:x\n/p/b.ts", "/p", "/p")).toBe("src/a.ts:1:x\nb.ts");
        expect(displayPaths("/p/src/a.ts:1:x", "/p/src", "/p")).toBe("src/a.ts:1:x");
        expect(displayPaths("/elsewhere/a.ts", "/elsewhere", "/p")).toBe("/elsewhere/a.ts");
        expect(displayPaths("1:x", "/p/a.ts", "/p")).toBe("1:x");
    });
});

describe("pageLines", () => {
    const out = ["a:1:x", "b:2:x", "c:3:x", "d:4:x", "e:5:x", ""].join("\n");

    test("P1 no paging keys leaves output untouched", () => {
        expect(pageLines(out, undefined, undefined)).toBe(out);
    });

    test("P2 head_limit keeps the first lines and says how to get the rest", () => {
        expect(pageLines(out, undefined, 2)).toBe(
            ["a:1:x", "b:2:x", "… 3 more lines (pass offset: 2 for the next page)"].join("\n"),
        );
    });

    test("P3 offset is page two, not page one again", () => {
        expect(pageLines(out, 2, 2)).toBe(
            ["c:3:x", "d:4:x", "… 1 more line (pass offset: 4 for the next page)"].join("\n"),
        );
        expect(pageLines(out, 4, undefined)).toBe("e:5:x");
    });
});
