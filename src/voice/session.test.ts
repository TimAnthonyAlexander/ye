import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { logText, startVoiceSession, type SessionCommand } from "./session.ts";

const fake = (env: Record<string, string> = {}): SessionCommand => ({
    cmd: [process.execPath, join(import.meta.dir, "fixtures", "fakeMic.ts")],
    env,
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

describe("startVoiceSession", () => {
    test("records, then hands back what it heard", async () => {
        const session = startVoiceSession(fake({ FAKE_MIC_TEXT: "fix the login bug" }));
        await session.listening;
        expect(await session.stop()).toBe("fix the login bug");
    });

    test("silence comes back empty", async () => {
        const session = startVoiceSession(fake());
        await session.listening;
        expect(await session.stop()).toBe("");
    });

    test("a program that dies before recording rejects with its reason", async () => {
        const session = startVoiceSession(fake({ FAKE_MIC_FAIL: "1" }));
        expect(session.listening).rejects.toThrow("No default input device found");
        await session.listening.catch(() => {});
    });

    test("stopping before it records gives nothing and ends the program", async () => {
        const session = startVoiceSession(fake({ FAKE_MIC_TEXT: "never" }));
        expect(await session.stop()).toBe("");
        expect(session.listening).rejects.toThrow();
        await session.listening.catch(() => {});
    });
});
