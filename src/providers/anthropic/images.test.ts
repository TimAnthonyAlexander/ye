import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ImageRef } from "../../images/types.ts";
import type { Message } from "../types.ts";
import { buildRequest } from "./adapt.ts";

let dir: string;
let image: ImageRef;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ye-anthropic-images-"));
    const path = join(dir, "a.png");
    await writeFile(path, new Uint8Array([1, 2, 3]));
    image = {
        path,
        mediaType: "image/png",
        width: 10,
        height: 10,
        originalWidth: 10,
        originalHeight: 10,
        source: "/Users/me/a.png",
        tag: 1,
    };
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

const request = (messages: readonly Message[]) =>
    buildRequest({ model: "claude-opus-5-5", messages, stream: true });

test("a pasted image goes before the prompt, as base64 with its caption", () => {
    const { body } = request([{ role: "user", content: "what is this?", images: [image] }]);
    const content = body.messages[0]?.content ?? [];
    expect(content[0]).toEqual({
        type: "image",
        source: { type: "base64", media_type: "image/png", data: "AQID" },
    });
    expect(content[1]).toEqual({ type: "text", text: "[Image #1: source: /Users/me/a.png]" });
    expect(content[2]).toMatchObject({ type: "text", text: "what is this?" });
});

test("an image Read returned travels inside its tool_result", () => {
    const { body } = request([
        { role: "user", content: "look" },
        {
            role: "assistant",
            content: null,
            tool_calls: [
                { id: "t1", type: "function", function: { name: "Read", arguments: "{}" } },
            ],
        },
        { role: "tool", tool_call_id: "t1", content: "<read>", images: [image] },
    ]);
    const result = body.messages[2]?.content[0];
    expect(result).toMatchObject({ type: "tool_result", tool_use_id: "t1" });
    const blocks = (result as { content: unknown[] }).content;
    expect(blocks[0]).toEqual({ type: "text", text: "<read>" });
    expect(blocks[1]).toMatchObject({ type: "image", source: { data: "AQID" } });
});

test("the prefix hash names the stored file, not its bytes", async () => {
    const messages: Message[] = [{ role: "user", content: "x", images: [image] }];
    const first = request(messages).prefixHash;
    await writeFile(image.path, new Uint8Array([9, 9, 9]));
    expect(request(messages).prefixHash).toBe(first);
});

test("an image whose stored copy is gone becomes a note", async () => {
    await rm(image.path);
    const { body } = request([{ role: "user", content: "x", images: [image] }]);
    expect(body.messages[0]?.content[0]).toMatchObject({
        type: "text",
        text: expect.stringContaining("no longer exists"),
    });
});
