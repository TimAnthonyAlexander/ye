import { afterEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "ink";
import { ChatInput } from "./input.tsx";
import { modelFor } from "../voice/catalogue.ts";
import type { VoiceSetup } from "../voice/index.ts";
import { _setMicLockDir } from "../voice/micLock.ts";
import { parseReplacements } from "../voice/replace.ts";
import { closeVoice } from "../voice/session.ts";
import { wakeSettings } from "../voice/wake.ts";

// The real lock belongs to the Ye windows running on this machine: reading it
// made these tests wait on their microphone, and claiming it took it from them.
_setMicLockDir(mkdtempSync(join(tmpdir(), "ye-voicehold-lock-")));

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
    always: null,
    speech: null,
    replacements: [],
};

const liveVoice: VoiceSetup = {
    model: modelFor("parakeet")!,
    command: {
        cmd: [process.execPath, join(import.meta.dir, "../voice/fixtures/fakeStream.ts")],
        env: { FAKE_STREAM_WORDS: "make the button blue" },
        streaming: true,
    },
    always: null,
    speech: null,
    replacements: [],
};

const handsFree = (words: string): VoiceSetup => ({
    model: modelFor("parakeet")!,
    command: {
        cmd: [process.execPath, join(import.meta.dir, "../voice/fixtures/fakeStream.ts")],
        env: { FAKE_STREAM_WORDS: words },
        streaming: true,
    },
    always: { ...wakeSettings({ silenceSeconds: 1 }), silenceMs: 300, sound: false },
    speech: null,
    replacements: parseReplacements(undefined),
});

const mount = (
    setup: VoiceSetup = voice,
    handlers: { onSubmit?: (text: string) => void; onVoiceCancel?: () => void } = {},
) => {
    const stdout = new FakeStdout();
    const stdin = new KeyStdin();
    const instance = render(
        <ChatInput
            onSubmit={handlers.onSubmit ?? (() => {})}
            disabled={false}
            voice={setup}
            {...(handlers.onVoiceCancel ? { onVoiceCancel: handlers.onVoiceCancel } : {})}
        />,
        {
            stdout: stdout as unknown as NodeJS.WriteStream,
            stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true,
            patchConsole: false,
            exitOnCtrlC: false,
        },
    );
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

describe("hands-free voice", () => {
    test("the wake phrase starts a message that sends itself after the silence", async () => {
        const sent: string[] = [];
        const { stdout, unmount } = mount(handsFree("hey clanker make the button blue"), {
            onSubmit: (text) => sent.push(text),
        });
        try {
            await waitFor(() => stdout.frame.includes('say "hey clanker" to talk'));
            await waitFor(() => stdout.frame.includes("● listening"));
            await waitFor(() => sent.length > 0);
            expect(sent).toEqual(["Make the button blue"]);
            await waitFor(() => !stdout.frame.includes("● listening"));
        } finally {
            unmount();
        }
    });

    test("a draft in the input goes out with it", async () => {
        const sent: string[] = [];
        const { stdin, unmount } = mount(handsFree("hey clanker make the button blue"), {
            onSubmit: (text) => sent.push(text),
        });
        try {
            await type(stdin, "please");
            await waitFor(() => sent.length > 0);
            expect(sent).toEqual(["please make the button blue"]);
        } finally {
            unmount();
        }
    });

    test("a cancel phrase stops the running turn and sends nothing", async () => {
        const sent: string[] = [];
        let cancels = 0;
        const { unmount } = mount(handsFree("hey clanker stop please"), {
            onSubmit: (text) => sent.push(text),
            onVoiceCancel: () => cancels++,
        });
        try {
            await waitFor(() => cancels > 0);
            await Bun.sleep(400);
            expect(sent).toEqual([]);
        } finally {
            unmount();
        }
    });
});
