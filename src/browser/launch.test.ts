import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { killGroup } from "../tools/bash/kill.ts";
import {
    browserArgs,
    launchBrowser,
    parseDevToolsActivePort,
    pruneStaleProfiles,
} from "./launch.ts";

describe("parseDevToolsActivePort", () => {
    test("port and browser path", () => {
        expect(parseDevToolsActivePort("53211\n/devtools/browser/4b1c-9e\n")).toEqual({
            port: 53211,
            path: "/devtools/browser/4b1c-9e",
        });
    });

    test("CRLF line endings", () => {
        expect(parseDevToolsActivePort("9222\r\n/devtools/browser/x\r\n")).toEqual({
            port: 9222,
            path: "/devtools/browser/x",
        });
    });

    test("a half-written file is not an endpoint", () => {
        expect(parseDevToolsActivePort("")).toBeNull();
        expect(parseDevToolsActivePort("53211")).toBeNull();
        expect(parseDevToolsActivePort("53211\n")).toBeNull();
    });

    test("junk is rejected", () => {
        expect(parseDevToolsActivePort("abc\n/devtools/browser/x")).toBeNull();
        expect(parseDevToolsActivePort("0\n/devtools/browser/x")).toBeNull();
        expect(parseDevToolsActivePort("70000\n/devtools/browser/x")).toBeNull();
        expect(parseDevToolsActivePort("9222\n/devtools/page/x")).toBeNull();
    });
});

test("browserArgs: headless, own profile, ephemeral port", () => {
    const args = browserArgs("/p/123");
    expect(args).toContain("--headless=new");
    expect(args).toContain("--remote-debugging-port=0");
    expect(args).toContain("--user-data-dir=/p/123");
    expect(args).toContain("--no-first-run");
    expect(args).toContain("--no-default-browser-check");
    expect(args).not.toContain("--enable-automation");
});

describe.skipIf(process.platform === "win32")("launchBrowser with a fake binary", () => {
    let dir: string;
    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "ye-browser-"));
    });
    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    const fakeBinary = (body: string): string => {
        const path = join(dir, "fake-chrome");
        writeFileSync(
            path,
            [
                "#!/bin/sh",
                'for a in "$@"; do case "$a" in --user-data-dir=*) P="${a#--user-data-dir=}";; esac; done',
                body,
            ].join("\n"),
        );
        chmodSync(path, 0o755);
        return path;
    };

    test("reads the endpoint the browser writes into its profile", async () => {
        const bin = fakeBinary(
            'sleep 0.1; printf "4567\\n/devtools/browser/abc\\n" > "$P/DevToolsActivePort"; exec sleep 30',
        );
        const launched = await launchBrowser(bin, {
            profileRoot: join(dir, "profiles"),
            timeoutMs: 5000,
        });
        try {
            expect(launched.wsUrl).toBe("ws://127.0.0.1:4567/devtools/browser/abc");
            expect(launched.profileDir).toBe(join(dir, "profiles", String(process.pid)));
        } finally {
            killGroup(launched.proc, "SIGKILL");
            await launched.proc.exited;
        }
    });

    test("a browser that exits early fails fast and leaves no profile", async () => {
        const bin = fakeBinary("exit 3");
        const started = Date.now();
        await expect(
            launchBrowser(bin, { profileRoot: join(dir, "profiles"), timeoutMs: 5000 }),
        ).rejects.toThrow(/exited/);
        expect(Date.now() - started).toBeLessThan(2000);
        expect(existsSync(join(dir, "profiles", String(process.pid)))).toBe(false);
    });

    test("a browser that never opens its port times out and is killed", async () => {
        const bin = fakeBinary("exec sleep 30");
        await expect(
            launchBrowser(bin, { profileRoot: join(dir, "profiles"), timeoutMs: 300 }),
        ).rejects.toThrow(/within 300ms/);
    });

    test("an abort stops the launch", async () => {
        const bin = fakeBinary("exec sleep 30");
        const ac = new AbortController();
        setTimeout(() => ac.abort(), 100);
        await expect(
            launchBrowser(bin, {
                profileRoot: join(dir, "profiles"),
                timeoutMs: 5000,
                signal: ac.signal,
            }),
        ).rejects.toThrow(/aborted/);
    });
});

test("pruneStaleProfiles removes profiles of dead processes only", () => {
    const root = mkdtempSync(join(tmpdir(), "ye-profiles-"));
    try {
        const mine = join(root, String(process.pid));
        const dead = join(root, "999999");
        const other = join(root, "not-a-pid");
        for (const d of [mine, dead, other]) mkdirSync(d);
        pruneStaleProfiles(root);
        expect(existsSync(mine)).toBe(true);
        expect(existsSync(dead)).toBe(false);
        expect(existsSync(other)).toBe(true);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
