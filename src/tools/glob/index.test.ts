import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "../types.ts";
import { GlobTool } from "./index.ts";

let root: string;

const ctx = (cwd: string): ToolContext => ({ cwd }) as unknown as ToolContext;

const glob = async (args: Record<string, unknown>, cwd = root): Promise<string> => {
    const r = await GlobTool.execute(args, ctx(cwd));
    if (!r.ok) throw new Error(r.error);
    return r.value as string;
};

// Files f1..fN, f1 the oldest, one second apart.
const seed = async (n: number): Promise<void> => {
    for (let i = 1; i <= n; i++) {
        const path = join(root, "src", `f${i}.ts`);
        await writeFile(path, "x");
        await utimes(path, 1_000_000 + i, 1_000_000 + i);
    }
};

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ye-glob-"));
    await mkdir(join(root, "src"));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

describe("GlobTool", () => {
    test("lists paths relative to the working directory, newest first, one per line", async () => {
        await seed(3);
        expect(await glob({ pattern: "**/*.ts" })).toBe("src/f3.ts\nsrc/f2.ts\nsrc/f1.ts");
    });

    test("head_limit: 1 is the newest match, and the tail says how many more", async () => {
        await seed(3);
        expect(await glob({ pattern: "**/*.ts", head_limit: 1 })).toBe(
            "src/f3.ts\n… 2 more files (pass offset: 1 for the next page, or narrow the pattern or path)",
        );
    });

    test("offset pages on, and past the end is an error naming the count", async () => {
        await seed(3);
        expect(await glob({ pattern: "**/*.ts", head_limit: 1, offset: 2 })).toBe("src/f1.ts");
        const r = await GlobTool.execute({ pattern: "**/*.ts", offset: 3 }, ctx(root));
        expect(r).toEqual({ ok: false, error: "offset 3 is past the end: 3 files match." });
    });

    test("defaults to 100 paths", async () => {
        await seed(105);
        const lines = (await glob({ pattern: "**/*.ts" })).split("\n");
        expect(lines).toHaveLength(101);
        expect(lines[0]).toBe("src/f105.ts");
        expect(lines[100]).toStartWith("… 5 more files (pass offset: 100");
    });

    test("a search root outside the working directory keeps paths usable", async () => {
        await seed(1);
        const elsewhere = await mkdtemp(join(tmpdir(), "ye-glob-cwd-"));
        try {
            const out = await glob({ pattern: "**/*.ts", path: root }, elsewhere);
            expect(out).toBe(
                root.startsWith(`${homedir()}/`)
                    ? `~${root.slice(homedir().length)}/src/f1.ts`
                    : join(root, "src", "f1.ts"),
            );
        } finally {
            await rm(elsewhere, { recursive: true, force: true });
        }
    });

    test("no match says so in words", async () => {
        expect(await glob({ pattern: "**/*.py" })).toBe("No files found");
    });
});
