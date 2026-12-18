import { afterEach, describe, expect, test } from "bun:test";
import {
    holdAwake,
    inhibitorCommand,
    releaseAwake,
    setKeepAwakeEnabled,
    stopKeepAwake,
} from "./keepAwake.ts";

describe("inhibitorCommand", () => {
    test("macOS waits on ye's pid with caffeinate", () => {
        expect(inhibitorCommand("darwin", 42, () => false)).toEqual([
            "/usr/bin/caffeinate",
            "-i",
            "-w",
            "42",
        ]);
    });

    test("linux uses systemd-inhibit only when present", () => {
        expect(inhibitorCommand("linux", 42, () => false)).toBeNull();
        const argv = inhibitorCommand("linux", 42, (bin) => bin === "systemd-inhibit");
        expect(argv?.[0]).toBe("systemd-inhibit");
        expect(argv?.at(-1)).toContain("kill -0 42");
    });

    test("windows holds the execution state until ye exits", () => {
        const argv = inhibitorCommand("win32", 42, () => false);
        expect(argv?.[0]).toBe("powershell");
        expect(argv?.at(-1)).toContain("Get-Process -Id 42");
        expect(argv?.at(-1)).toContain("0x80000001");
    });

    test("other platforms get none", () => {
        expect(inhibitorCommand("freebsd", 42, () => true)).toBeNull();
    });
});

const caffeinateRunning = (): boolean =>
    Bun.spawnSync(["pgrep", "-f", `caffeinate -i -w ${process.pid}$`]).exitCode === 0;

describe.skipIf(process.platform !== "darwin")("on macOS", () => {
    afterEach(() => {
        stopKeepAwake();
        setKeepAwakeEnabled(false);
    });

    test("holds caffeinate while working and keeps it through the grace", async () => {
        setKeepAwakeEnabled(true);
        holdAwake();
        await Bun.sleep(200);
        expect(caffeinateRunning()).toBe(true);
        releaseAwake();
        await Bun.sleep(200);
        expect(caffeinateRunning()).toBe(true);
        stopKeepAwake();
        await Bun.sleep(200);
        expect(caffeinateRunning()).toBe(false);
    });

    test("does nothing when disabled", async () => {
        holdAwake();
        await Bun.sleep(200);
        expect(caffeinateRunning()).toBe(false);
    });
});
