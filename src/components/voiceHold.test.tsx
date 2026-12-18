import { afterEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { render } from "ink";
import { ChatInput } from "./input.tsx";
import { modelFor } from "../voice/catalogue.ts";
import type { VoiceSetup } from "../voice/index.ts";
import { closeVoice } from "../voice/session.ts";

class FakeStdout extends EventEmitter {
    readonly isTTY = false;
    readonly columns = 80;
    frame = "";
    write(chunk: string): boolean {
        this.frame = chunk;
        return true;
    }
}

// Hands Ink one queued key per read, as patch-stdin does.
class KeyStdin extends EventEmitter {
    readonly isTTY = true;
    private queue: string[] = [];
    setRawMode(): this {
        return this;
    }
    setEncoding(): this {
        return this;
    }
    ref(): this {
        return this;
    }
    unref(): this {
        return this;
    }
    read(): string | null {
        return this.queue.shift() ?? null;
    }
    press(key: string): void {
        this.queue.push(key);
        this.emit("readable");
    }
}

const voice: VoiceSetup = {
    model: modelFor("parakeet")!,
    command: {
        cmd: [process.execPath, join(import.meta.dir, "../voice/fixtures/fakeMic.ts")],
        env: { FAKE_MIC_TEXT: "add a test for it" },
        streaming: false,
    },
};

const liveVoice: VoiceSetup = {
    model: modelFor("parakeet")!,
    command: {
        cmd: [process.execPath, join(import.meta.dir, "../voice/fixtures/fakeStream.ts")],
        env: { FAKE_STREAM_WORDS: "make the button blue" },
        streaming: true,
    },
};

const mount = (setup: VoiceSetup = voice) => {
    const stdout = new FakeStdout();
    const stdin = new KeyStdin();
    const instance = render(<ChatInput onSubmit={() => {}} disabled={false} voice={setup} />, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
    });
    return {
        stdout,
        stdin,
        unmount: () => {
            instance.unmount();
            instance.cleanup();
        },
    };
};

const type = async (stdin: KeyStdin, text: string): Promise<void> => {
    for (const ch of text) {
        stdin.press(ch);
        await Bun.sleep(5);
    }
};

// A held Space as the terminal sends it: the press, the initial delay, then
// auto-repeat for `ms`.
const holdSpace = async (stdin: KeyStdin, ms: number): Promise<void> => {
    stdin.press(" ");
    await Bun.sleep(220);
    const end = performance.now() + ms;
    while (performance.now() < end) {
        stdin.press(" ");
        await Bun.sleep(30);
    }
};

const waitFor = async (check: () => boolean, ms = 3000): Promise<void> => {
    const end = performance.now() + ms;
    while (!check()) {
        if (performance.now() > end) throw new Error("timed out");
        await Bun.sleep(10);
    }
};

afterEach(() => closeVoice());

describe("hold Space to dictate", () => {
    test("a held Space records and puts the transcript at the cursor", async () => {
        const { stdout, stdin, unmount } = mount();
        try {
            await type(stdin, "please");
            await holdSpace(stdin, 400);
            expect(stdout.frame).toContain("listening");
            await waitFor(() => stdout.frame.includes("please add a test for it #"));
            expect(stdout.frame).not.toContain("listening");
            expect(stdout.frame).not.toContain("please  ");
        } finally {
            unmount();
        }
    });

    test("a streaming model shows the words while Space is held", async () => {
        const { stdout, stdin, unmount } = mount(liveVoice);
        try {
            const holding = holdSpace(stdin, 1200);
            await waitFor(() => stdout.frame.includes("make the button"));
            expect(stdout.frame).toContain("● listening");
            await holding;
            await waitFor(
                () => !stdout.frame.includes("listening") && !stdout.frame.includes("transcribing"),
            );
            expect(stdout.frame).toContain("make the button blue");
        } finally {
            unmount();
        }
    });

    test("tapped spaces stay spaces", async () => {
        const { stdout, stdin, unmount } = mount();
        try {
            await type(stdin, "a b c");
            await Bun.sleep(50);
            expect(stdout.frame).toContain("a b c");
            expect(stdout.frame).not.toContain("microphone");
        } finally {
            unmount();
        }
    });

    test("Esc while listening throws the recording away", async () => {
        const { stdout, stdin, unmount } = mount();
        try {
            await type(stdin, "x");
            await holdSpace(stdin, 300);
            expect(stdout.frame).toContain("listening");
            stdin.press("\x1b");
            await Bun.sleep(400);
            expect(stdout.frame).not.toContain("listening");
            expect(stdout.frame).not.toContain("add a test");
        } finally {
            unmount();
        }
    });
});
