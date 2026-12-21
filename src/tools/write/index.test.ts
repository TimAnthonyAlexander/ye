import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../../config/index.ts";
import type { Provider } from "../../providers/index.ts";
import { _wipeSessionCheckpoints } from "../../storage/checkpoints.ts";
import { getTurnCheckpointDir } from "../../storage/paths.ts";
import { writeDiffStat } from "../../components/toolSummary.ts";
import { ReadTool } from "../read/index.ts";
import type { ToolContext } from "../types.ts";
import { WriteTool } from "./index.ts";

const PROJECT_ID = "write-test-project";
const SESSION_ID = "write-test-session";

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
    sessionId: SESSION_ID,
    projectId: PROJECT_ID,
    turnIndex: 0,
    turnState: { readFiles: new Map(), todos: [] },
    provider: stubProvider,
    config: stubConfig,
    activeModel: "stub-model",
    headless: false,
    log: () => {},
    ...overrides,
});

const readInto = async (ctx: ToolContext, path: string): Promise<void> => {
    const r = await ReadTool.execute({ path }, ctx);
    if (!r.ok) throw new Error(`Read failed: ${r.error}`);
};

interface ManifestShape {
    readonly turnIndex: number;
    readonly entries: ReadonlyArray<{
        readonly path: string;
        readonly snapshotName: string | null;
    }>;
}

const loadManifest = async (turnIndex: number): Promise<ManifestShape> => {
    const turnDir = getTurnCheckpointDir(PROJECT_ID, SESSION_ID, turnIndex);
    const raw = await readFile(join(turnDir, "manifest.json"), "utf8");
    return JSON.parse(raw) as ManifestShape;
};

beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "ye-write-test-"));
});

afterEach(async () => {
    await _wipeSessionCheckpoints(PROJECT_ID, SESSION_ID);
    await rm(workDir, { recursive: true, force: true });
});

describe("WriteTool", () => {
    test("W1 resolves a relative path against cwd", async () => {
        const ctx = makeCtx();
        const r = await WriteTool.execute({ path: "rel.txt", content: "x" }, ctx);
        expect(r.ok).toBe(true);
        expect(await Bun.file(join(workDir, "rel.txt")).text()).toBe("x");
        expect(ctx.turnState.readFiles.has(join(workDir, "rel.txt"))).toBe(true);
    });

    test("W1b creates the folders a new file needs", async () => {
        const path = join(workDir, "ht-talk", "nested", "settings.json");
        const r = await WriteTool.execute({ path, content: "{}\n" }, makeCtx());
        expect(r.ok).toBe(true);
        expect(await Bun.file(path).text()).toBe("{}\n");
    });

    test("W2 rejects overwrite without prior Read", async () => {
        const path = join(workDir, "existing.txt");
        await writeFile(path, "old", "utf8");
        const ctx = makeCtx();
        const r = await WriteTool.execute({ path, content: "new" }, ctx);
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.error).toContain("Read");
            expect(r.error).toContain("before overwriting it.");
        }
        // Original on disk must be untouched.
        expect(await readFile(path, "utf8")).toBe("old");
    });

    test("W3 rejects overwrite when file changed since Read (hash mismatch)", async () => {
        const path = join(workDir, "drift.txt");
        await writeFile(path, "v0", "utf8");
        const ctx = makeCtx();
        await readInto(ctx, path);
        await writeFile(path, "v0-drifted", "utf8");
        const r = await WriteTool.execute({ path, content: "v1" }, ctx);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain("has been modified since you last Read it");
    });

    test("W4 new file does NOT require prior Read", async () => {
        const path = join(workDir, "new.txt");
        const ctx = makeCtx();
        const r = await WriteTool.execute({ path, content: "fresh content" }, ctx);
        expect(r.ok).toBe(true);
        expect(await readFile(path, "utf8")).toBe("fresh content");
    });

    test("W4b the result names the file and whether it was created; an overwrite reports line counts", async () => {
        const path = join(workDir, "counts.txt");
        const ctx = makeCtx();
        const created = await WriteTool.execute({ path, content: "a\nb\nc" }, ctx);
        expect(created).toEqual({
            ok: true,
            value: '<write path="counts.txt" created="true" lines="3" bytes="5">',
        });
        const r = await WriteTool.execute({ path, content: "a\nB\nc\nd" }, ctx);
        expect(r).toEqual({
            ok: true,
            value: '<write path="counts.txt" created="false" lines="4" bytes="7" added="2" removed="1">',
        });
        expect(writeDiffStat(r)).toEqual({ added: 2, removed: 1 });
        expect(writeDiffStat(created)).toBeNull();
    });

    test("W5 new-file checkpoint records null-snapshot marker", async () => {
        const path = join(workDir, "fresh.txt");
        const ctx = makeCtx();
        const r = await WriteTool.execute({ path, content: "xxx" }, ctx);
        expect(r.ok).toBe(true);
        const manifest = await loadManifest(0);
        expect(manifest.entries.length).toBe(1);
        expect(manifest.entries[0]?.path).toBe(path);
        expect(manifest.entries[0]?.snapshotName).toBeNull();
    });

    test("W6 overwrite checkpoint copies the original content", async () => {
        const path = join(workDir, "ow.txt");
        await writeFile(path, "ORIGINAL", "utf8");
        const ctx = makeCtx();
        await readInto(ctx, path);
        const r = await WriteTool.execute({ path, content: "REPLACED" }, ctx);
        expect(r.ok).toBe(true);
        const manifest = await loadManifest(0);
        expect(manifest.entries.length).toBe(1);
        const snapshotName = manifest.entries[0]?.snapshotName;
        expect(snapshotName).not.toBeNull();
        const snap = await readFile(
            join(getTurnCheckpointDir(PROJECT_ID, SESSION_ID, 0), snapshotName!),
            "utf8",
        );
        expect(snap).toBe("ORIGINAL");
        // And the live file has the new content.
        expect(await readFile(path, "utf8")).toBe("REPLACED");
    });

    test("W7 overwrite refreshes readFiles hash to the new content", async () => {
        const path = join(workDir, "rh.txt");
        await writeFile(path, "v0", "utf8");
        const ctx = makeCtx();
        await readInto(ctx, path);
        const beforeHash = ctx.turnState.readFiles.get(path)?.hash;
        const r = await WriteTool.execute({ path, content: "v1" }, ctx);
        expect(r.ok).toBe(true);
        const afterHash = ctx.turnState.readFiles.get(path)?.hash;
        expect(afterHash).toBeDefined();
        expect(afterHash).not.toBe(beforeHash);
        // A subsequent Write in the same turn should not error on hash drift.
        const second = await WriteTool.execute({ path, content: "v2" }, ctx);
        expect(second.ok).toBe(true);
    });

    test("W8 checkpointFile is idempotent within a turn (manifest stays one entry)", async () => {
        const path = join(workDir, "idem.txt");
        await writeFile(path, "v0", "utf8");
        const ctx = makeCtx();
        await readInto(ctx, path);

        const r1 = await WriteTool.execute({ path, content: "v1" }, ctx);
        expect(r1.ok).toBe(true);
        const r2 = await WriteTool.execute({ path, content: "v2" }, ctx);
        expect(r2.ok).toBe(true);

        const manifest = await loadManifest(0);
        expect(manifest.entries.length).toBe(1);
        // Snapshot must still hold the original-original ("v0"), not "v1".
        const snapshotName = manifest.entries[0]?.snapshotName;
        expect(snapshotName).not.toBeNull();
        const snap = await readFile(
            join(getTurnCheckpointDir(PROJECT_ID, SESSION_ID, 0), snapshotName!),
            "utf8",
        );
        expect(snap).toBe("v0");
        expect(existsSync(path)).toBe(true);
        expect(await readFile(path, "utf8")).toBe("v2");
    });

    test("W9 LF content over a CRLF file is written as given, with a note", async () => {
        const path = join(workDir, "crlf.txt");
        await writeFile(path, "a\r\nb\r\n", "utf8");
        const ctx = makeCtx();
        await readInto(ctx, path);
        const r = await WriteTool.execute({ path, content: "x\ny\nz\n" }, ctx);
        expect(r.ok).toBe(true);
        expect(r.ok && r.value).toContain("now written with LF");
        expect(await readFile(path, "utf8")).toBe("x\ny\nz\n");
        const again = await WriteTool.execute({ path, content: "w\n" }, ctx);
        expect(again.ok).toBe(true);
    });

    test("W9b a non-UTF-8 file is not rewritten with replacement characters", async () => {
        const path = join(workDir, "latin1.txt");
        const bytes = Buffer.concat([
            Buffer.from("x".repeat(200)),
            Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]),
        ]);
        await writeFile(path, bytes);
        const ctx = makeCtx();
        await readInto(ctx, path);
        const r = await WriteTool.execute({ path, content: `${"x".repeat(200)}caf\uFFFD!\n` }, ctx);
        expect(r.ok).toBe(false);
        expect(Buffer.compare(await readFile(path), bytes)).toBe(0);
    });

    test("W10 content that carries \\r is written as given", async () => {
        const path = join(workDir, "to-lf.txt");
        await writeFile(path, "a\r\nb\r\n", "utf8");
        const ctx = makeCtx();
        await readInto(ctx, path);
        await WriteTool.execute({ path, content: "x\r\ny\n" }, ctx);
        expect(await readFile(path, "utf8")).toBe("x\r\ny\n");
    });

    test("W11 an LF file and a new file stay LF", async () => {
        const path = join(workDir, "lf.txt");
        await writeFile(path, "a\nb\n", "utf8");
        const ctx = makeCtx();
        await readInto(ctx, path);
        await WriteTool.execute({ path, content: "x\ny\n" }, ctx);
        expect(await readFile(path, "utf8")).toBe("x\ny\n");
        const fresh = join(workDir, "fresh.txt");
        await WriteTool.execute({ path: fresh, content: "x\ny\n" }, ctx);
        expect(await readFile(fresh, "utf8")).toBe("x\ny\n");
    });

    test("W12 a BOM survives an overwrite, and the file stays editable", async () => {
        const path = join(workDir, "bom.txt");
        await writeFile(path, "\uFEFFold\n", "utf8");
        const ctx = makeCtx();
        await readInto(ctx, path);
        const r = await WriteTool.execute({ path, content: "new\n" }, ctx);
        expect(r.ok).toBe(true);
        const bytes = new Uint8Array(await readFile(path));
        expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
        expect(await Bun.file(path).text()).toBe("new\n");
        const again = await WriteTool.execute({ path, content: "newer\n" }, ctx);
        expect(again.ok).toBe(true);
    });

    test("W13 content bringing its own BOM gets no second one", async () => {
        const path = join(workDir, "bom2.txt");
        await writeFile(path, "\uFEFFold\n", "utf8");
        const ctx = makeCtx();
        await readInto(ctx, path);
        await WriteTool.execute({ path, content: "\uFEFFnew\n" }, ctx);
        const bytes = [...new Uint8Array(await readFile(path))];
        expect(bytes.slice(0, 4)).toEqual([0xef, 0xbb, 0xbf, 0x6e]);
    });
});
