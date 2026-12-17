import { describe, expect, test } from "bun:test";
import { render } from "ink";
import { EventEmitter } from "node:events";
import { useSyncExternalStore } from "react";
import { Chat } from "./chat.tsx";
import { TranscriptBuilder, TranscriptStore } from "./transcriptBuilder.ts";

const ANSI = new RegExp("\\u001b\\[[0-9;]*m", "g");

// Records every frame, not just the last: the bug this guards against lived
// for exactly one frame between two renders.
class FrameLog extends EventEmitter {
    readonly isTTY = false;
    readonly columns = 60;
    readonly frames: string[] = [];
    write(chunk: string): boolean {
        // Ink's unmount writes a bare newline and an empty drain write; neither is a frame.
        if (chunk.trim().length > 0) this.frames.push(chunk.replace(ANSI, ""));
        return true;
    }
}

// Chat reads PgUp/PgDn, and Ink's input hook needs a stdin it can put in raw mode.
class FakeStdin extends EventEmitter {
    readonly isTTY = true;
    setRawMode(): this {
        return this;
    }
    setEncoding(): this {
        return this;
    }
    read(): null {
        return null;
    }
    ref(): this {
        return this;
    }
    unref(): this {
        return this;
    }
}

const View = ({ store }: { store: TranscriptStore }) => {
    const snap = useSyncExternalStore(store.subscribe, store.get);
    return (
        <Chat
            items={snap.items}
            streamingText={snap.streamingText}
            streamingContinues={snap.streamingContinues}
            streaming={true}
            verbose={false}
            jumpToken={0}
            columns={60}
            paneRows={200}
        />
    );
};

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 40));

describe("streaming a reply", () => {
    test("a finished paragraph is in every frame after it first appears", async () => {
        const store = new TranscriptStore();
        const builder = new TranscriptBuilder(store, { maxRetries: 3, rateLimitMaxRetries: 10 });
        const out = new FrameLog();
        const instance = render(<View store={store} />, {
            stdout: out as unknown as NodeJS.WriteStream,
            stdin: new FakeStdin() as unknown as NodeJS.ReadStream,
            debug: true,
            patchConsole: false,
            exitOnCtrlC: false,
        });

        // Each paragraph is on screen as streaming text before its blank line
        // arrives, as it is when a model streams token by token.
        builder.handle({ type: "model.text", delta: "first paragraph ends here" });
        await tick();
        builder.handle({ type: "model.text", delta: "\n\nsecond paragraph" });
        await tick();
        builder.handle({ type: "model.text", delta: "\n\nthird" });
        await tick();
        builder.finish();
        await tick();
        instance.unmount();
        instance.cleanup();

        const first = out.frames.findIndex((f) => f.includes("first paragraph ends here"));
        expect(first).toBeGreaterThanOrEqual(0);
        const missing = out.frames
            .slice(first)
            .filter((f) => !f.includes("first paragraph ends here"));
        expect(missing).toEqual([]);
        expect(out.frames.at(-1)).toContain("third");
    });
});
