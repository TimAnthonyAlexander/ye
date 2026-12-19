import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWrite } from "./fs.ts";

let dir: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ye-fs-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("atomicWrite", () => {
    test("writes through a symlink and keeps the link", async () => {
        const target = join(dir, "YE.md");
        const link = join(dir, "CLAUDE.md");
        writeFileSync(target, "old\n");
        symlinkSync("YE.md", link);

        await atomicWrite(link, "new\n", { preserveMode: true });

        expect(lstatSync(link).isSymbolicLink()).toBe(true);
        expect(readFileSync(target, "utf8")).toBe("new\n");
        expect(readFileSync(link, "utf8")).toBe("new\n");
    });

    test("creates a new file", async () => {
        const path = join(dir, "new.txt");
        await atomicWrite(path, "hello");
        expect(readFileSync(path, "utf8")).toBe("hello");
    });
});
