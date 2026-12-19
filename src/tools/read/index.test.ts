import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../../config/index.ts";
import { isImageToolValue } from "../../images/types.ts";
import type { Provider } from "../../providers/index.ts";
import { getProjectDir } from "../../storage/paths.ts";
import type { ToolContext } from "../types.ts";
import { destroyBackgroundManager, getBackgroundManager } from "../bash/background.ts";
import { ReadTool } from "./index.ts";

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

const visionProvider: Provider = {
    ...stubProvider,
    capabilities: { ...stubProvider.capabilities, vision: true },
};

const SAMPLE_PNG = join(import.meta.dir, "../../../img/YE_Mention.png");

const stubConfig: Config = {
    defaultProvider: "stub",
    providers: { stub: { baseUrl: "https://example.test", apiKeyEnv: "STUB_KEY" } },
    defaultModel: { provider: "stub", model: "stub-model" },
};

let workDir: string;

const makeCtx = (overrides: Partial<ToolContext> = {}): ToolContext => ({
    cwd: workDir,
    signal: new AbortController().signal,
    sessionId: "read-test-session",
    projectId: "read-test-project",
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
    workDir = await mkdtemp(join(tmpdir(), "ye-read-test-"));
});

afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
});

// An image Read stores its copy under the project's own directory in ~/.ye;
// the project id here is this suite's alone.
afterAll(async () => {
    await rm(getProjectDir("read-test-project"), { recursive: true, force: true });
});

describe("ReadTool", () => {
    test("R1 returns a string value (not an object)", async () => {
        const path = join(workDir, "f.txt");
        await writeFile(path, "hello\nworld\n", "utf8");
        const r = await ReadTool.execute({ path }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(typeof r.value).toBe("string");
        }
    });

    test("R2 resolves a relative path against cwd", async () => {
        await writeFile(join(workDir, "rel.txt"), "hello\n", "utf8");
        const ctx = makeCtx();
        const r = await ReadTool.execute({ path: "rel.txt" }, ctx);
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.value).toContain(`<read path="${join(workDir, "rel.txt")}"`);
        expect(ctx.turnState.readFiles.has(join(workDir, "rel.txt"))).toBe(true);
    });

    test("R3 reports missing file", async () => {
        const r = await ReadTool.execute({ path: join(workDir, "nope.txt") }, makeCtx());
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain("file not found");
    });

    test("R4 header includes path, total lines, and range", async () => {
        const path = join(workDir, "h.txt");
        await writeFile(path, "a\nb\nc\n", "utf8");
        const r = await ReadTool.execute({ path }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            const firstLine = r.value.split("\n")[0];
            expect(firstLine).toBe(`<read path="${path}" lines="3" range="1-3">`);
            expect(r.value.split("\n")).toHaveLength(4);
        }
    });

    test("R5 numbered content uses real newlines (not escape sequences)", async () => {
        const path = join(workDir, "n.txt");
        await writeFile(path, "alpha\nbeta\ngamma", "utf8");
        const r = await ReadTool.execute({ path }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            expect(r.value).not.toContain("\\n");
            const lines = r.value.split("\n");
            expect(lines[1]).toBe("1\talpha");
            expect(lines[2]).toBe("2\tbeta");
            expect(lines[3]).toBe("3\tgamma");
        }
    });

    test("R6 preserves single backslashes byte-for-byte", async () => {
        const path = join(workDir, "bs1.txt");
        // File contains exactly: \Device  (one literal backslash)
        await writeFile(path, "\\Device", "utf8");
        const r = await ReadTool.execute({ path }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            // Must contain exactly one backslash before "Device".
            expect(r.value).toContain("\\Device");
            expect(r.value).not.toContain("\\\\Device");
        }
    });

    test("R7 preserves double backslashes byte-for-byte (the regression case)", async () => {
        const path = join(workDir, "bs2.txt");
        // Source represents: const re = /\\/g; — two literal backslashes between slashes.
        const fileBody = "const re = /\\\\/g;\n";
        await writeFile(path, fileBody, "utf8");
        const r = await ReadTool.execute({ path }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            // Exactly two backslashes — not four (the JSON.stringify regression).
            expect(r.value).toContain("/\\\\/g");
            expect(r.value).not.toContain("/\\\\\\\\/g");
        }
    });

    test("R8 preserves backticks byte-for-byte", async () => {
        const path = join(workDir, "tick.txt");
        const fileBody = "const x = `hello`;\n";
        await writeFile(path, fileBody, "utf8");
        const r = await ReadTool.execute({ path }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            expect(r.value).toContain("`hello`");
        }
    });

    test("R9 preserves double quotes byte-for-byte (no JSON escaping)", async () => {
        const path = join(workDir, "q.txt");
        await writeFile(path, 'say "hi"\n', "utf8");
        const r = await ReadTool.execute({ path }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            expect(r.value).toContain('say "hi"');
            expect(r.value).not.toContain('say \\"hi\\"');
        }
    });

    test("R10 round-trip: file body re-extractable from result without unescape", async () => {
        const path = join(workDir, "rt.txt");
        // A line with mixed escape-prone characters — backslash, backtick, quote, tab.
        const body = `line1: \\\`hi\` "ok"\n\tline2 with tab\n`;
        await writeFile(path, body, "utf8");
        const r = await ReadTool.execute({ path }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            // Strip the header line and the line-number prefixes; what's left
            // joined by "\n" is the body without its final newline.
            const lines = r.value.split("\n").slice(1);
            const stripped = lines.map((l) => l.replace(/^\d+\t/, "")).join("\n");
            expect(`${stripped}\n`).toBe(body);
        }
    });

    test("R11 offset+limit produces correct shown range", async () => {
        const path = join(workDir, "big.txt");
        const body = Array.from({ length: 20 }, (_, i) => `row-${i + 1}`).join("\n") + "\n";
        await writeFile(path, body, "utf8");
        const r = await ReadTool.execute({ path, offset: 6, limit: 3 }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            const firstLine = r.value.split("\n")[0];
            expect(firstLine).toBe(`<read path="${path}" lines="20" range="6-8">`);
            expect(r.value).toContain("\n6\trow-6");
            expect(r.value).toContain("\n7\trow-7");
            expect(r.value).toContain("\n8\trow-8");
            expect(r.value).not.toContain("row-5");
            expect(r.value).not.toContain("row-9");
        }
    });

    test("R11b offset 0 and 1 both start at line 1", async () => {
        const path = join(workDir, "one.txt");
        await writeFile(path, "first\nsecond\n", "utf8");
        for (const offset of [0, 1]) {
            const r = await ReadTool.execute({ path, offset, limit: 1 }, makeCtx());
            expect(r.ok).toBe(true);
            if (r.ok && typeof r.value === "string") {
                expect(r.value).toBe(`<read path="${path}" lines="2" range="1-1">\n1\tfirst`);
            }
        }
    });

    test("R11c a result over the size limit is refused with a paging hint", async () => {
        const path = join(workDir, "huge.txt");
        await writeFile(path, `${"x".repeat(150)}\n`.repeat(2000), "utf8");
        const ctx = makeCtx();
        const r = await ReadTool.execute({ path }, ctx);
        expect(r.ok).toBe(false);
        if (!r.ok) {
            // Measured with the line numbers, as the limit is.
            expect(r.error).toContain("lines 1-2000 are 304 KB, over Read's 195 KB limit");
            expect(r.error).toContain("offset and limit");
        }
        expect(ctx.turnState.readFiles.has(path)).toBe(false);
        const page = await ReadTool.execute({ path, limit: 500 }, ctx);
        expect(page.ok).toBe(true);
    });

    test("R11d one huge line is refused with a Grep hint, not a paging one", async () => {
        const path = join(workDir, "min.js");
        await writeFile(path, `a\n${"y".repeat(250_000)}\n`, "utf8");
        const r = await ReadTool.execute({ path }, makeCtx());
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.error).toContain("Line 2 alone is 244 KB");
            expect(r.error).toContain("Grep");
        }
    });

    test("R11e a repeat Read of unchanged lines points back at the result still in history", async () => {
        const path = join(workDir, "same.txt");
        await writeFile(path, "one\ntwo\n", "utf8");
        const ctx = makeCtx();
        const first = await ReadTool.execute({ path }, ctx);
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        const history = [
            { role: "tool" as const, tool_call_id: "t1", content: String(first.value) },
        ];

        const again = await ReadTool.execute({ path }, { ...ctx, history });
        expect(again.ok).toBe(true);
        if (again.ok) {
            expect(String(again.value)).toStartWith(
                `<read path="${path}" lines="2" range="1-2" unchanged="true">`,
            );
        }

        const otherRange = await ReadTool.execute({ path, limit: 1 }, { ...ctx, history });
        if (otherRange.ok) expect(String(otherRange.value)).toContain("1\tone");
    });

    test("R11f no stub once the earlier result left history or the file changed", async () => {
        const path = join(workDir, "gone.txt");
        await writeFile(path, "one\n", "utf8");
        const ctx = makeCtx();
        const first = await ReadTool.execute({ path }, ctx);
        if (!first.ok) throw new Error("read failed");
        const snipped = [{ role: "tool" as const, tool_call_id: "t1", content: "[snipped]" }];
        const afterSnip = await ReadTool.execute({ path }, { ...ctx, history: snipped });
        if (afterSnip.ok) expect(String(afterSnip.value)).toContain("1\tone");

        const history = [
            {
                role: "tool" as const,
                tool_call_id: "t2",
                content: String(afterSnip.ok && afterSnip.value),
            },
        ];
        await writeFile(path, "changed\n", "utf8");
        const afterChange = await ReadTool.execute({ path }, { ...ctx, history });
        if (afterChange.ok) expect(String(afterChange.value)).toContain("1\tchanged");
    });

    test("R12 records hash so subsequent Edit succeeds", async () => {
        const path = join(workDir, "h.txt");
        await writeFile(path, "hello", "utf8");
        const ctx = makeCtx();
        await ReadTool.execute({ path }, ctx);
        expect(ctx.turnState.readFiles.has(path)).toBe(true);
        expect(ctx.turnState.readFiles.get(path)?.hash.length ?? 0).toBeGreaterThan(0);
    });

    test("R13 rejects a PNG on a provider that sends no images", async () => {
        const path = join(workDir, "shot.png");
        const png = new Uint8Array(4096);
        png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
        for (let i = 8; i < png.length; i++) png[i] = (i * 37) % 256;
        await writeFile(path, png);
        const r = await ReadTool.execute({ path }, makeCtx());
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.error).toContain("binary file");
            expect(r.error).toContain("does not receive images");
        }
    });

    test("R13b returns a PNG as an image on a provider that sends images", async () => {
        const path = join(workDir, "real.png");
        await writeFile(path, await Bun.file(SAMPLE_PNG).bytes());
        const r = await ReadTool.execute({ path }, makeCtx({ provider: visionProvider }));
        expect(r.ok).toBe(true);
        if (r.ok && isImageToolValue(r.value)) {
            expect(r.value.image.mediaType).toBe("image/png");
            expect(r.value.image.source).toBe(path);
            expect(r.value.text).toStartWith(`<read path="${path}" image="image/png" size="`);
            expect(await Bun.file(r.value.image.path).exists()).toBe(true);
        } else {
            throw new Error("expected an image value");
        }
    });

    test("R13c a non-image behind an image extension is an error, not mojibake", async () => {
        const path = join(workDir, "fake.png");
        await writeFile(path, new Uint8Array([0x00, 0x01, 0x02, 0x00, 0xff]));
        const r = await ReadTool.execute({ path }, makeCtx({ provider: visionProvider }));
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain("not an image");
    });

    test("R14 a rejected binary file is not recorded as read", async () => {
        const path = join(workDir, "blob.bin");
        await writeFile(path, new Uint8Array([0x00, 0x01, 0x02, 0x00, 0xff]));
        const ctx = makeCtx();
        const r = await ReadTool.execute({ path }, ctx);
        expect(r.ok).toBe(false);
        expect(ctx.turnState.readFiles.has(path)).toBe(false);
    });

    test("R15 accepts UTF-8 text with multi-byte characters", async () => {
        const path = join(workDir, "utf8.txt");
        await writeFile(path, "Grüße aus Münster 🌊\nzweite Zeile\n", "utf8");
        const r = await ReadTool.execute({ path }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            expect(r.value).toContain("Grüße aus Münster 🌊");
        }
    });

    test("R16 accepts text carrying a stray replacement char below the ratio", async () => {
        const path = join(workDir, "stray.txt");
        await writeFile(path, `${"a".repeat(500)}�${"b".repeat(500)}\n`, "utf8");
        const r = await ReadTool.execute({ path }, makeCtx());
        expect(r.ok).toBe(true);
    });

    test("R17 empty file produces a header with range 1-1 and a single numbered empty line", async () => {
        const path = join(workDir, "empty.txt");
        await writeFile(path, "", "utf8");
        const r = await ReadTool.execute({ path }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            const lines = r.value.split("\n");
            expect(lines[0]).toBe(`<read path="${path}" lines="1" range="1-1">`);
            expect(lines[1]).toBe("1\t");
        }
    });
});

describe("ReadTool — negative offsets", () => {
    const tenRows = Array.from({ length: 10 }, (_, i) => `row-${i + 1}`).join("\n") + "\n";

    test("RN1 offset -3 reads the last three lines of text", async () => {
        const path = join(workDir, "tail.txt");
        await writeFile(path, tenRows, "utf8");
        const r = await ReadTool.execute({ path, offset: -3 }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            expect(r.value.split("\n")[0]).toBe(`<read path="${path}" lines="10" range="8-10">`);
            expect(r.value).toContain("\n8\trow-8");
            expect(r.value).toContain("\n10\trow-10");
            expect(r.value).not.toContain("row-7");
        }
    });

    test("RN2 a negative offset larger than the file starts at line 1", async () => {
        const path = join(workDir, "short.txt");
        await writeFile(path, tenRows, "utf8");
        const r = await ReadTool.execute({ path, offset: -500, limit: 2 }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            expect(r.value).toContain("\n1\trow-1");
            expect(r.value).not.toContain("row-3");
        }
    });

    test("RN3 an offset past the end says how long the file is", async () => {
        const path = join(workDir, "end.txt");
        await writeFile(path, tenRows, "utf8");
        const r = await ReadTool.execute({ path, offset: 50 }, makeCtx());
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain("which has 10 lines");
    });
});

describe("ReadTool — did-you-mean on a missing path", () => {
    test("RM1 a typo in the name suggests the real file", async () => {
        await writeFile(join(workDir, "config.ts"), "x", "utf8");
        const r = await ReadTool.execute({ path: join(workDir, "confg.ts") }, makeCtx());
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.error).toContain("file not found");
            expect(r.error).toContain("Did you mean this?");
            expect(r.error).toContain("config.ts");
        }
    });

    test("RM2 another extension and a look-alike apostrophe are both suggested", async () => {
        await writeFile(join(workDir, "index.tsx"), "x", "utf8");
        await writeFile(join(workDir, "tim\u2019s notes.md"), "x", "utf8");
        const a = await ReadTool.execute({ path: join(workDir, "index.ts") }, makeCtx());
        expect(a.ok).toBe(false);
        if (!a.ok) expect(a.error).toContain("index.tsx");
        const b = await ReadTool.execute({ path: join(workDir, "tim's notes.md") }, makeCtx());
        expect(b.ok).toBe(false);
        if (!b.ok) expect(b.error).toContain("tim\u2019s notes.md");
    });

    test("RM3 a missing folder names the nearest existing one and the likely full path", async () => {
        await mkdir(join(workDir, "src", "tools", "read"), { recursive: true });
        await writeFile(join(workDir, "src", "tools", "read", "index.ts"), "x", "utf8");
        const r = await ReadTool.execute(
            { path: join(workDir, "src", "tool", "read", "index.ts") },
            makeCtx(),
        );
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.error).toContain("does not exist. The nearest folder that does is");
            expect(r.error).toContain("\n  src/tools/read/index.ts");
        }
        const swapped = await ReadTool.execute(
            { path: join(workDir, "src", "tools", "raed", "index.ts") },
            makeCtx(),
        );
        if (!swapped.ok) expect(swapped.error).toContain("\n  src/tools/read/index.ts");
    });

    test("RM4 a path from the wrong root suggests the same path under the working directory", async () => {
        const repo = join(workDir, "repo");
        await mkdir(join(repo, "src"), { recursive: true });
        await writeFile(join(repo, "src", "a.ts"), "x", "utf8");
        const r = await ReadTool.execute(
            { path: join(workDir, "src", "a.ts") },
            makeCtx({ cwd: repo }),
        );
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain("Did you mean this?\n  src/a.ts");
    });

    test("RM5 a directory is called a directory, not a missing file", async () => {
        await mkdir(join(workDir, "sub"));
        const r = await ReadTool.execute({ path: join(workDir, "sub") }, makeCtx());
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain("is a directory, not a file");
    });

    test("RM6 nothing similar means no suggestion", async () => {
        await writeFile(join(workDir, "alpha.txt"), "x", "utf8");
        const r = await ReadTool.execute({ path: join(workDir, "zzzzzz.md") }, makeCtx());
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).not.toContain("Did you mean");
    });
});

describe("ReadTool — a background id instead of a path", () => {
    test("RB1 reading a background shell's id points at BashOutput", async () => {
        const sid = "read-bg-hint-session";
        const id = getBackgroundManager(sid).start("sleep 30", workDir, 60_000, "tc");
        try {
            const r = await ReadTool.execute(
                { path: join(workDir, id) },
                makeCtx({ sessionId: sid }),
            );
            expect(r.ok).toBe(false);
            if (!r.ok) {
                expect(r.error).toContain("is a background shell, not a file");
                expect(r.error).toContain("BashOutput");
            }
        } finally {
            destroyBackgroundManager(sid);
        }
    });

    test("RB2 an ordinary missing file is still file not found", async () => {
        const r = await ReadTool.execute({ path: join(workDir, "bash-77") }, makeCtx());
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain("file not found");
    });
});
