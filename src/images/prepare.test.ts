import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunImage } from "./bunImage.ts";
import { MAX_IMAGE_EDGE, prepareImage, prepareImageFile } from "./prepare.ts";

const SAMPLE_PNG = join(import.meta.dir, "../../img/YE_Mention.png");

let dir: string;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ye-images-"));
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

// Made here rather than read from a README screenshot: those are retaken at
// whatever size the docs need, past the edge cap.
const smallPng = async () => {
    const Image = bunImage();
    if (!Image) throw new Error("Bun.Image missing");
    return new Image(SAMPLE_PNG).resize(800, 400).png().bytes();
};

test("a small PNG is stored byte for byte", async () => {
    const bytes = await smallPng();
    const r = await prepareImage(bytes, { dir, tag: 3 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ref.mediaType).toBe("image/png");
    expect(r.ref.tag).toBe(3);
    expect(r.ref.width).toBe(r.ref.originalWidth);
    expect(await Bun.file(r.ref.path).bytes()).toEqual(new Uint8Array(bytes));
});

test("an image past the edge cap is scaled down, aspect kept", async () => {
    const Image = bunImage();
    if (!Image) throw new Error("Bun.Image missing");
    const big = await new Image(SAMPLE_PNG).resize(4000, 1000).png().bytes();
    const r = await prepareImage(big, { dir });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.ref.width).toBe(MAX_IMAGE_EDGE);
    expect(r.ref.height).toBe(500);
    expect(r.ref.originalWidth).toBe(4000);
    const stored = await new Image(r.ref.path).metadata();
    expect(stored.width).toBe(MAX_IMAGE_EDGE);
});

test("the same image is stored once", async () => {
    const bytes = await Bun.file(SAMPLE_PNG).bytes();
    await prepareImage(bytes, { dir });
    await prepareImage(bytes, { dir });
    expect(await readdir(dir)).toHaveLength(1);
});

test("bytes that are no image are refused", async () => {
    const r = await prepareImage(new TextEncoder().encode("hello"), { dir });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("not an image");
});

test("a file keeps its path as the source", async () => {
    const r = await prepareImageFile(SAMPLE_PNG, { dir });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.ref.source).toBe(SAMPLE_PNG);
});
