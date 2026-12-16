import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
            expect(firstLine).toBe(`<read path="${path}" lines="4" range="1-4">`);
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
            expect(lines[1]).toBe("     1\talpha");
            expect(lines[2]).toBe("     2\tbeta");
            expect(lines[3]).toBe("     3\tgamma");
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
            // joined by "\n" must equal the original body (minus the implicit
            // trailing empty line from .split("\n")).
            const lines = r.value.split("\n").slice(1);
            const stripped = lines.map((l) => l.replace(/^\s*\d+\t/, "")).join("\n");
            expect(stripped).toBe(body);
        }
    });

    test("R11 offset+limit produces correct shown range", async () => {
        const path = join(workDir, "big.txt");
        const body = Array.from({ length: 20 }, (_, i) => `row-${i + 1}`).join("\n") + "\n";
        await writeFile(path, body, "utf8");
        const r = await ReadTool.execute({ path, offset: 5, limit: 3 }, makeCtx());
        expect(r.ok).toBe(true);
        if (r.ok && typeof r.value === "string") {
            const firstLine = r.value.split("\n")[0];
            expect(firstLine).toBe(`<read path="${path}" lines="21" range="6-8">`);
            expect(r.value).toContain("     6\trow-6");
            expect(r.value).toContain("     7\trow-7");
            expect(r.value).toContain("     8\trow-8");
            expect(r.value).not.toContain("row-5");
            expect(r.value).not.toContain("row-9");
        }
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
            expect(lines[1]).toBe("     1\t");
        }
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
