import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OUTPUT_CAP, OutputCapture, capturePair, pump } from "./capture.ts";

const enc = new TextEncoder();

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ye-capture-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

const feed = (capture: OutputCapture, text: string, chunk = 4096): void => {
    const bytes = enc.encode(text);
    for (let i = 0; i < bytes.length; i += chunk) capture.push(bytes.subarray(i, i + chunk));
    capture.finish();
};

const numbered = (n: number): string =>
    Array.from({ length: n }, (_, i) => `line ${i + 1} ${"x".repeat(40)}`).join("\n") + "\n";

describe("OutputCapture", () => {
    test("output under the cap comes back whole and saves nothing", async () => {
        const path = join(dir, "small.log");
        const c = new OutputCapture(path);
        feed(c, "hello\nworld\n");
        expect(c.render()).toBe("hello\nworld\n");
        expect(await Bun.file(path).exists()).toBe(false);
    });

    test("long output keeps the start and the end, cut on line breaks", () => {
        const c = new OutputCapture(join(dir, "long.log"));
        feed(c, numbered(3000));
        const out = c.render();
        expect(out.length).toBeLessThan(OUTPUT_CAP + 400);
        expect(out).toStartWith("line 1 ");
        expect(out).toContain("line 3000 ");
        expect(out).toMatch(/\[lines (\d+)-(\d+) of 3000 cut \(\d+ KB\); full output saved to /);
        const [, first, last] = out.match(/\[lines (\d+)-(\d+) of 3000/)!;
        expect(out).toContain(`line ${Number(first) - 1} `);
        expect(out).not.toContain(`line ${first} `);
        expect(out).not.toContain(`line ${last} `);
        expect(out).toContain(`line ${Number(last) + 1} `);
    });

    test("the saved file holds the exact bytes", async () => {
        const path = join(dir, "exact.log");
        const text = numbered(2000);
        feed(new OutputCapture(path), text, 777);
        expect(await Bun.file(path).text()).toBe(text);
        expect((await stat(path)).mode & 0o777).toBe(0o600);
    });

    test("multi-byte characters split across chunks decode intact", () => {
        const c = new OutputCapture(null);
        feed(c, "grüße 🌊\n".repeat(10), 3);
        expect(c.render()).toBe("grüße 🌊\n".repeat(10));
    });

    test("one long line is cut without splitting a surrogate pair", () => {
        const c = new OutputCapture(null);
        feed(c, "🌊".repeat(40_000));
        const out = c.render();
        expect(out).toContain("[part of line 1 of 1 cut");
        expect(out).toContain("the full output was not saved");
        expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
        expect(out).not.toMatch(/(?<![\ud800-\udbff])[\udc00-\udfff]/);
    });

    test("a save that fails is reported, not thrown", async () => {
        const blocker = join(dir, "missing-file-as-dir");
        await Bun.write(blocker, "a file, not a folder");
        const c = new OutputCapture(join(blocker, "x.log"));
        feed(c, numbered(3000));
        expect(c.render()).toContain("the full output could not be saved");
    });
});

describe("pump", () => {
    test("reads a stream through and finishes the capture", async () => {
        const { stdout } = capturePair(dir, "t");
        const stream = new Response(numbered(3000)).body!;
        await pump(stream, stdout);
        const out = stdout.render();
        expect(out).toContain("of 3000 cut");
        const path = out.match(/saved to (\S+?);/)![1]!;
        expect(path.startsWith(dir)).toBe(true);
        expect(await Bun.file(path).text()).toBe(numbered(3000));
    });
});
