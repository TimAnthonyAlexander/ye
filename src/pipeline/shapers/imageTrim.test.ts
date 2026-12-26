import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../../config/index.ts";
import type { ImageRef } from "../../images/types.ts";
import type { Message, Provider } from "../../providers/index.ts";
import type { SessionState } from "../state.ts";
import { IMAGE_BYTES_FLOOR, IMAGE_BYTES_TRIGGER, imageTrim } from "./imageTrim.ts";
import type { ShaperContext } from "./types.ts";

const dir = mkdtempSync(join(tmpdir(), "ye-image-trim-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// One raw MB is about 1.33 MB of base64 in the request.
const MB = 1024 * 1024;
let n = 0;
const image = (rawBytes: number): ImageRef => {
    n += 1;
    const path = join(dir, `${n}.png`);
    writeFileSync(path, new Uint8Array(rawBytes));
    return {
        path,
        mediaType: "image/png",
        width: 1000,
        height: 800,
        originalWidth: 1000,
        originalHeight: 800,
        source: `/shots/${n}.png`,
    };
};

const shot = (id: string, ref: ImageRef): Message => ({
    role: "tool",
    tool_call_id: id,
    content: "<screenshot>",
    images: [ref],
});

const ctxFor = (history: Message[], vision = true): ShaperContext => ({
    state: { history } as unknown as SessionState,
    session: { appendEvent: async () => {} },
    provider: { capabilities: { vision } } as unknown as Provider,
    config: {} as Config,
    model: "claude-opus-5-6",
    budget: { maxTokens: 1, initialMaxTokens: 1, tokensFreedThisTurn: 0 },
});

const sentBytes = (history: readonly Message[]): number =>
    history
        .flatMap((m) => m.images ?? [])
        .reduce((total, ref) => total + Math.ceil(Bun.file(ref.path).size / 3) * 4, 0);

describe("imageTrim", () => {
    it("leaves history alone under the trigger", async () => {
        const history = [shot("a", image(MB)), shot("b", image(MB))];
        expect(await imageTrim.run(ctxFor(history))).toBe("skip");
        expect(history.every((m) => m.images?.length === 1)).toBe(true);
    });

    it("drops the oldest images down to the floor and says so where they were", async () => {
        const history = Array.from({ length: 15 }, (_, i) => shot(`c${i}`, image(400_000)));
        expect(sentBytes(history)).toBeGreaterThan(IMAGE_BYTES_TRIGGER);
        const ctx = ctxFor(history);
        expect(await imageTrim.run(ctx)).toBe("applied");

        expect(sentBytes(history)).toBeLessThanOrEqual(IMAGE_BYTES_FLOOR);
        const kept = history.filter((m) => m.images);
        expect(kept.at(-1)).toBe(history.at(-1));
        const first = history[0];
        expect(first?.images).toBeUndefined();
        expect(first?.tool_call_id).toBe("c0");
        expect(first?.content).toContain("<screenshot>");
        expect(first?.content).toContain("source: /shots/");
        expect(first?.content).toContain("no longer sent");
        expect(ctx.budget.tokensFreedThisTurn).toBeGreaterThan(0);
    });

    it("never drops the newest image, however large", async () => {
        const history = [shot("d", image(5 * MB)), shot("e", image(3.7 * MB))];
        await imageTrim.run(ctxFor(history));
        expect(history[0]?.images).toBeUndefined();
        expect(history[1]?.images).toHaveLength(1);
    });

    it("skips a provider that sends no images", async () => {
        const history = Array.from({ length: 15 }, (_, i) => shot(`f${i}`, image(400_000)));
        expect(await imageTrim.run(ctxFor(history, false))).toBe("skip");
    });
});
