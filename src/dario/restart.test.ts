import { describe, expect, test } from "bun:test";
import type { ProbeResult } from "./install.ts";
import { proxyArgsOf, restartDarioProxy, type RestartDeps } from "./restart.ts";

// A process table: pid → command line and parent. Stopped pids die at once;
// `comesBack` makes the probe answer only after a spawn (or a supervisor).
const fakeDeps = (
    procs: Record<number, { command: string; parent?: number; port?: number }>,
    opts: { answersBeforeSpawn?: boolean } = {},
) => {
    const alive = new Set(Object.keys(procs).map(Number));
    const stopped: number[] = [];
    const spawned: string[][] = [];
    const deps: RestartDeps = {
        listeners: (port) => [...alive].filter((pid) => (procs[pid]?.port ?? -1) === port),
        commandOf: (pid) => (alive.has(pid) ? (procs[pid]?.command ?? null) : null),
        parentOf: (pid) => procs[pid]?.parent ?? null,
        stop: (pid) => {
            stopped.push(pid);
            alive.delete(pid);
        },
        alive: (pid) => alive.has(pid),
        probe: async (): Promise<ProbeResult> =>
            spawned.length > 0 || opts.answersBeforeSpawn === true
                ? { status: "running" }
                : { status: "unreachable" },
        spawn: (argv) => spawned.push([...argv]),
        which: () => "/opt/homebrew/bin/dario",
        claudeLogin: () => true,
        sleep: async () => {},
    };
    return { deps, stopped, spawned };
};

describe("proxyArgsOf", () => {
    test("keeps everything from proxy on", () => {
        expect(proxyArgsOf("node /opt/homebrew/bin/dario proxy --no-claude-auth")).toEqual([
            "proxy",
            "--no-claude-auth",
        ]);
        expect(proxyArgsOf("node /opt/homebrew/bin/dario login")).toBeNull();
    });
});

describe("restartDarioProxy", () => {
    test("stops the proxy and starts it with the same arguments", async () => {
        const f = fakeDeps({
            43640: { command: "node /opt/homebrew/bin/dario proxy --pool-fallback", port: 3456 },
        });
        const result = await restartDarioProxy("http://localhost:3456", f.deps);
        expect(result).toEqual({
            ok: true,
            note: "dario restarted (`dario proxy --pool-fallback`).",
        });
        expect(f.stopped).toEqual([43640]);
        expect(f.spawned).toEqual([["/opt/homebrew/bin/dario", "proxy", "--pool-fallback"]]);
    });

    test("stops the Node wrapper too when dario relaunched itself under Bun", async () => {
        const f = fakeDeps({
            10: { command: "node /usr/bin/dario proxy" },
            11: { command: "bun run /usr/bin/dario proxy", parent: 10, port: 3456 },
        });
        await restartDarioProxy("http://localhost:3456", f.deps);
        expect(f.stopped).toEqual([11, 10]);
    });

    test("never stops another program on the port", async () => {
        const f = fakeDeps({ 7: { command: "python -m http.server 3456", port: 3456 } });
        const result = await restartDarioProxy("http://localhost:3456", f.deps);
        expect(result).toEqual({
            ok: false,
            error: "Port 3456 is used by another program (python -m http.server 3456), not dario.",
        });
        expect(f.stopped).toEqual([]);
        expect(f.spawned).toEqual([]);
    });

    test("a proxy that is not running is just started", async () => {
        const f = fakeDeps({});
        const result = await restartDarioProxy("http://localhost:3456", f.deps);
        expect(result.ok && result.note).toBe("dario was not running; started it (`dario proxy`).");
        expect(f.spawned).toEqual([["/opt/homebrew/bin/dario", "proxy"]]);
    });

    test("a proxy on another machine is left alone", async () => {
        const f = fakeDeps({});
        const result = await restartDarioProxy("http://gpu-box:3456", f.deps);
        expect(result).toEqual({
            ok: false,
            error: "dario runs on gpu-box:3456, not on this machine.",
        });
    });
});
