import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STT_DIR } from "../storage/paths.ts";
import { _setMicLockDir, claimMic, otherHolder, ownsMic, releaseMic } from "./micLock.ts";

let dir: string;
const other = Bun.spawn(["sleep", "60"]);

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ye-mic-"));
    _setMicLockDir(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
afterAll(() => {
    other.kill();
    _setMicLockDir(STT_DIR);
});

const heldBy = (pid: number, use: string): void =>
    writeFileSync(join(dir, "mic.lock"), `${pid} ${use}`);

test("hands-free never takes the microphone from another window listening hands-free", () => {
    heldBy(other.pid, "wake");
    expect(claimMic("wake")).toBe(false);
    expect(otherHolder()).toEqual({ pid: other.pid, use: "wake" });
    expect(ownsMic()).toBe(false);
});

test("a Space hold takes it from anyone, and the other window sees it lost it", () => {
    heldBy(other.pid, "wake");
    expect(claimMic("hold")).toBe(true);
    expect(readFileSync(join(dir, "mic.lock"), "utf8")).toBe(`${process.pid} hold`);
    expect(ownsMic()).toBe(true);
});

test("hands-free takes it from a window holding it for dictation only", () => {
    heldBy(other.pid, "hold");
    expect(claimMic("wake")).toBe(true);
});

test("a lock left by a dead process or an unreadable one is nobody's", () => {
    heldBy(2 ** 22 + 12345, "wake");
    expect(otherHolder()).toBeNull();
    expect(claimMic("wake")).toBe(true);
    writeFileSync(join(dir, "mic.lock"), "garbage");
    expect(claimMic("wake")).toBe(true);
    expect(ownsMic()).toBe(true);
});

test("release frees it only when this process holds it", () => {
    heldBy(other.pid, "wake");
    releaseMic();
    expect(otherHolder()?.pid).toBe(other.pid);
    expect(claimMic("hold")).toBe(true);
    releaseMic();
    expect(otherHolder()).toBeNull();
    expect(claimMic("wake")).toBe(true);
});
