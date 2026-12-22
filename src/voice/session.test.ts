import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _setMicLockDir, ownsMic } from "./micLock.ts";
import { closeVoice, listenForWake, logText, recordVoice, type SessionCommand } from "./session.ts";
import { exitError } from "./stream.ts";

// A recording takes the lock; the real one would take the microphone from the
// Ye windows running on this machine.
const lockDir = mkdtempSync(join(tmpdir(), "ye-session-lock-"));
_setMicLockDir(lockDir);

const otherWindow = Bun.spawn(["sleep", "60"]);
afterAll(() => otherWindow.kill());
const otherWindowTakesMic = (): void =>
    writeFileSync(join(lockDir, "mic.lock"), `${otherWindow.pid} wake`);

const fake = (env: Record<string, string> = {}): SessionCommand => ({
    cmd: [process.execPath, join(import.meta.dir, "fixtures", "fakeMic.ts")],
    env,
    streaming: false,
});

const fakeStream = (env: Record<string, string> = {}): SessionCommand => ({
    cmd: [process.execPath, join(import.meta.dir, "fixtures", "fakeStream.ts")],
    env,
    streaming: true,
});

const until = async (check: () => boolean, ms = 3000): Promise<void> => {
    const end = performance.now() + ms;
    while (!check()) {
        if (performance.now() > end) throw new Error("timed out");
        await Bun.sleep(10);
    }
};

describe("recordVoice on a streaming model", () => {
    test("shows the words as they come and hands back the phrase", async () => {
        const seen: string[] = [];
        const rec = recordVoice(fakeStream({ FAKE_STREAM_WORDS: "add a test" }), (text) =>
            seen.push(text),
        );
        await rec.listening;
        await until(() => seen.includes("add a test"));
        expect(seen.slice(0, 3)).toEqual(["add", "add a", "add a test"]);
        expect(await rec.stop()).toBe("add a test");
    });

    test("the next recording gets only its own phrase", async () => {
        const command = fakeStream({ FAKE_STREAM_WORDS: "one two", FAKE_STREAM_REPEAT: "2" });
        let last = "";
        const first = recordVoice(command, (text) => (last = text));
        await first.listening;
        await until(() => last === "one two");
        expect(await first.stop()).toBe("one two");

        last = "";
        const second = recordVoice(command, (text) => (last = text));
        await second.listening;
        await until(() => last === "one two");
        expect(await second.stop()).toBe("one two");
    });

    test("nothing said comes back empty", async () => {
        const rec = recordVoice(fakeStream({ FAKE_STREAM_WORDS: "" }));
        await rec.listening;
        expect(await rec.stop()).toBe("");
    });

    test("a program that dies before it starts rejects with its reason", async () => {
        const rec = recordVoice(fakeStream({ FAKE_STREAM_FAIL: "1" }));
        expect(rec.listening).rejects.toThrow("No default input device found");
        await rec.listening.catch(() => {});
    });
});

afterEach(() => closeVoice());

describe("two Ye windows", () => {
    test("a hold takes the microphone from another hands-free window and keeps it", async () => {
        otherWindowTakesMic();
        const command = fakeStream({ FAKE_STREAM_WORDS: "add a test" });
        const holders: (number | null)[] = [];
        listenForWake(command, {
            frame: () => {},
            interrupted: () => {},
            idle: () => true,
            failed: () => {},
            elsewhere: (pid) => holders.push(pid),
        });
        expect(holders).toEqual([otherWindow.pid]);

        let last = "";
        const rec = recordVoice(command, (text) => (last = text));
        expect(ownsMic()).toBe(true);
        expect(holders).toEqual([otherWindow.pid, null]);
        await rec.listening;
        // Past the lock check, which closes the program of a window without it.
        await Bun.sleep(700);
        await until(() => last === "add a test");
        expect(await rec.stop()).toBe("add a test");
        expect(ownsMic()).toBe(true);
    });

    for (const [name, command] of [
        ["streaming", fakeStream({ FAKE_STREAM_WORDS: "" })],
        ["batch", fake({ FAKE_MIC_TEXT: "lost" })],
    ] as const) {
        test(`losing it in the middle of a ${name} recording says so`, async () => {
            const rec = recordVoice(command);
            await rec.listening;
            otherWindowTakesMic();
            await Bun.sleep(400);
            const stopped = name === "batch" ? Bun.sleep(400).then(() => rec.stop()) : rec.stop();
            expect(await stopped.catch((err: Error) => err.message)).toBe(
                "another Ye window took the microphone",
            );
        });
    }
});

test("exitError leaves out the configuration the program prints", () => {
    const lines = [
        "YE_VOICE_PID 12",
        'VadModelConfig(silero_vad=SileroVadModelConfig(model="x"))',
        "OfflineRecognizerConfig(feat_config=FeatureExtractorConfig())",
        "Creating recognizer ...",
    ];
    expect(exitError(lines, 1).message).toBe(
        "the microphone program exited 1: Creating recognizer ...",
    );
});

describe("logText", () => {
    test("strips sherpa-onnx's source location", () => {
        expect(logText("/build/x/sherpa-onnx-microphone-offline.cc:main:188 Hello there.")).toBe(
            "Hello there.",
        );
        expect(logText("D:\\a\\csrc\\mic.cc:main:188 Hi")).toBe("Hi");
        expect(logText("/build/x/mic.cc:main:188 ")).toBe("");
    });
});

describe("recordVoice", () => {
    test("records, then hands back what it heard", async () => {
        const rec = recordVoice(fake({ FAKE_MIC_TEXT: "fix the login bug" }));
        await rec.listening;
        expect(await rec.stop()).toBe("fix the login bug #1");
    });

    test("the program stays up between recordings", async () => {
        const command = fake({ FAKE_MIC_TEXT: "again" });
        const first = recordVoice(command);
        await first.listening;
        expect(await first.stop()).toBe("again #1");
        const second = recordVoice(command);
        await second.listening;
        expect(await second.stop()).toBe("again #2");
    });

    test("a cancelled recording is thrown away and the next one still works", async () => {
        const command = fake({ FAKE_MIC_TEXT: "kept" });
        const first = recordVoice(command);
        await first.listening;
        first.cancel();
        const second = recordVoice(command);
        await second.listening;
        expect(await second.stop()).toBe("kept #2");
    });

    test("stopping before it records gives nothing, and the program is still usable", async () => {
        const command = fake({ FAKE_MIC_TEXT: "later" });
        const early = recordVoice(command);
        expect(await early.stop()).toBe("");
        const next = recordVoice(command);
        await next.listening;
        expect(await next.stop()).toMatch(/^later #\d$/);
    });

    test("another command starts a new program", async () => {
        const first = recordVoice(fake({ FAKE_MIC_TEXT: "one" }));
        await first.listening;
        expect(await first.stop()).toBe("one #1");
        const other = recordVoice(fake({ FAKE_MIC_TEXT: "two" }));
        await other.listening;
        expect(await other.stop()).toBe("two #1");
    });

    test("closeVoice ends the program; the next recording starts a fresh one", async () => {
        const command = fake({ FAKE_MIC_TEXT: "fresh" });
        const first = recordVoice(command);
        await first.listening;
        await first.stop();
        closeVoice();
        const next = recordVoice(command);
        await next.listening;
        expect(await next.stop()).toBe("fresh #1");
    });

    test("a program that dies before recording rejects with its reason", async () => {
        const rec = recordVoice(fake({ FAKE_MIC_FAIL: "1" }));
        expect(rec.listening).rejects.toThrow("No default input device found");
        await rec.listening.catch(() => {});
    });
});
