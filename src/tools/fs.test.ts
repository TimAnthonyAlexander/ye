import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
    linkSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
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

    test("a link to a missing file creates the target and keeps the link", async () => {
        const link = join(dir, "NOTES.md");
        symlinkSync("shared/NOTES.md", link);
        mkdirSync(join(dir, "shared"));
        rmSync(join(dir, "shared"), { recursive: true });
        mkdirSync(join(dir, "shared"));
        await atomicWrite(link, "x\n");
        expect(lstatSync(link).isSymbolicLink()).toBe(true);
        expect(readFileSync(join(dir, "shared", "NOTES.md"), "utf8")).toBe("x\n");
    });

    test("a symlink loop is refused, not replaced", async () => {
        symlinkSync("b", join(dir, "a"));
        symlinkSync("a", join(dir, "b"));
        expect(atomicWrite(join(dir, "a"), "x")).rejects.toThrow("symlink loop");
        expect(lstatSync(join(dir, "a")).isSymbolicLink()).toBe(true);
    });

    test("keeps the file's mode", async () => {
        const path = join(dir, "secret.env");
        writeFileSync(path, "a", { mode: 0o600 });
        await atomicWrite(path, "b", { preserveMode: true });
        expect(statSync(path).mode & 0o777).toBe(0o600);
    });

    test("a hard-linked file is written in place, so both names see it", async () => {
        const a = join(dir, "a.txt");
        const b = join(dir, "b.txt");
        writeFileSync(a, "old");
        linkSync(a, b);
        await atomicWrite(a, "new", { preserveMode: true });
        expect(readFileSync(b, "utf8")).toBe("new");
    });

    test("a failed write leaves no temp file behind", async () => {
        const path = join(dir, "sub");
        mkdirSync(path);
        expect(atomicWrite(path, "x", { preserveMode: true })).rejects.toThrow();
        await Bun.sleep(10);
        expect(readdirSync(dir)).toEqual(["sub"]);
    });
});
