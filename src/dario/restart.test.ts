import { describe, expect, test } from "bun:test";
import type { ProbeResult } from "./install.ts";
import {
    listenersFromSs,
    proxyArgsOf,
    restartDarioProxy,
    serviceFromCgroup,
    type RestartDeps,
    type Service,
} from "./restart.ts";

interface Proc {
    readonly command: string;
    readonly parent?: number;
    readonly port?: number;
    readonly service?: Service;
}

// A process table: stopped pids die at once. The probe answers with `running`
// before anything is spawned and with `installed` once Ye has started one.
const fakeDeps = (
    procs: Record<number, Proc>,
    opts: {
        running?: string | null;
        installed?: string;
        visible?: boolean;
        noTools?: boolean;
        serviceFails?: boolean;
        // The spawned dario quits on a port something else took.
        spawnedQuits?: boolean;
        adminToken?: string;
    } = {},
) => {
    const alive = new Set(Object.keys(procs).map(Number));
    const stopped: number[] = [];
    const spawned: string[][] = [];
    const services: string[] = [];
    const envs: Readonly<Record<string, string>>[] = [];
    const primed: string[] = [];
    const installed = opts.installed ?? "6.32.2";
    let current: string | null = opts.running === undefined ? "6.30.5" : opts.running;
    const deps: RestartDeps = {
        listeners: (port) => {
            if (opts.noTools) return null;
            if (opts.visible === false) return [];
            return [...alive].filter((pid) => procs[pid]?.port === port);
        },
        commandOf: (pid) => (alive.has(pid) ? (procs[pid]?.command ?? null) : null),
        parentOf: (pid) => procs[pid]?.parent ?? null,
        serviceOf: (pid) => procs[pid]?.service ?? null,
        restartService: (service) => {
            services.push(service.unit);
            if (opts.serviceFails) return { ok: false, error: "Access denied" };
            current = installed;
            return { ok: true };
        },
        stop: (pid) => {
            stopped.push(pid);
            alive.delete(pid);
            if (alive.size === 0 || ![...alive].some((p) => procs[p]?.port !== undefined)) {
                current = null;
            }
        },
        alive: (pid) => alive.has(pid),
        probe: async (): Promise<ProbeResult> =>
            current === null ? { status: "unreachable" } : { status: "running", version: current },
        installedVersion: async () => installed,
        adminToken: () => opts.adminToken ?? null,
        prime: async (_baseUrl, token) => {
            primed.push(token);
            return "New chats use work first.";
        },
        spawn: (argv, env) => {
            spawned.push([...argv]);
            envs.push(env);
            if (!opts.spawnedQuits) current = installed;
        },
        which: () => "/usr/local/bin/dario",
        claudeLogin: () => true,
        sleep: async () => {},
    };
    return {
        deps,
        stopped,
        spawned,
        services,
        envs,
        primed,
        // A supervisor bringing the old one back right after the stop.
        bringBack: (version: string) => {
            current = version;
        },
    };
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

describe("listenersFromSs", () => {
    test("reads the pids of what listens on the port", () => {
        const ss = [
            "State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process",
            'LISTEN 0      512        127.0.0.1:3456       0.0.0.0:*    users:(("bun",pid=2532027,fd=14))',
            'LISTEN 0      4096       127.0.0.1:34567      0.0.0.0:*    users:(("x",pid=9,fd=3))',
        ].join("\n");
        expect(listenersFromSs(ss, 3456)).toEqual([2532027]);
    });
});

describe("serviceFromCgroup", () => {
    test("a system unit, a user unit, and none", () => {
        expect(serviceFromCgroup("0::/system.slice/dario.service\n")).toEqual({
            unit: "dario.service",
            user: false,
        });
        expect(
            serviceFromCgroup(
                "0::/user.slice/user-1000.slice/user@1000.service/app.slice/dario.service",
            ),
        ).toEqual({ unit: "dario.service", user: true });
        expect(serviceFromCgroup("0::/user.slice/user-0.slice/session-3.scope")).toBeNull();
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
            note: "dario 6.32.2 restarted (`dario proxy --pool-fallback`).",
        });
        expect(f.stopped).toEqual([43640]);
        expect(f.spawned).toEqual([["/usr/local/bin/dario", "proxy", "--pool-fallback"]]);
        expect(f.envs).toEqual([{}]);
        expect(f.primed).toEqual([]);
    });

    test("with several accounts it starts in admin mode and reads each one", async () => {
        const f = fakeDeps(
            { 7: { command: "dario proxy", port: 3456 } },
            { adminToken: "tok", installed: "6.30.5" },
        );
        const result = await restartDarioProxy("http://localhost:3456", f.deps);
        expect(f.envs).toEqual([{ DARIO_ADMIN: "1", DARIO_ADMIN_TOKEN: "tok" }]);
        expect(f.primed).toEqual(["tok"]);
        expect(result).toEqual({
            ok: true,
            note: "dario 6.30.5 restarted (`dario proxy`).\nNew chats use work first.",
        });
    });

    test("stops the Node wrapper too when dario relaunched itself under Bun", async () => {
        const f = fakeDeps({
            10: { command: "node /usr/bin/dario proxy" },
            11: { command: "bun run /usr/bin/dario proxy", parent: 10, port: 3456 },
        });
        await restartDarioProxy("http://localhost:3456", f.deps);
        expect(f.stopped).toEqual([11, 10]);
    });

    test("a systemd service is restarted through systemd, never killed", async () => {
        const service = { unit: "dario.service", user: false };
        const f = fakeDeps(
            {
                2532018: { command: "node /usr/local/bin/dario proxy", service },
                2532027: {
                    command: "bun run /usr/local/bin/dario proxy",
                    parent: 2532018,
                    port: 3456,
                    service,
                },
            },
            { running: "6.12.3" },
        );
        const result = await restartDarioProxy("http://localhost:3456", f.deps);
        expect(result).toEqual({
            ok: true,
            note: "dario 6.32.2 restarted through systemd (dario.service).",
        });
        expect(f.services).toEqual(["dario.service"]);
        expect(f.stopped).toEqual([]);
        expect(f.spawned).toEqual([]);
    });

    test("a systemd restart that is refused names the command", async () => {
        const service = { unit: "dario.service", user: false };
        const f = fakeDeps(
            { 5: { command: "dario proxy", port: 3456, service } },
            { serviceFails: true },
        );
        const result = await restartDarioProxy("http://localhost:3456", f.deps);
        expect(result).toEqual({
            ok: false,
            error: "dario runs as the systemd service dario.service, and `systemctl restart dario.service` failed: Access denied. Run it with sudo.",
        });
    });

    test("an answering dario Ye cannot see is reported, not started over", async () => {
        const f = fakeDeps({}, { running: "6.12.3", visible: false });
        const result = await restartDarioProxy("http://localhost:3456", f.deps);
        expect(result.ok).toBe(false);
        expect(!result.ok && result.error).toContain(
            "dario 6.12.3 answers at localhost:3456, but Ye cannot see its process",
        );
        expect(f.spawned).toEqual([]);
    });

    test("without lsof or ss it says so", async () => {
        const f = fakeDeps({}, { noTools: true });
        const result = await restartDarioProxy("http://localhost:3456", f.deps);
        expect(!result.ok && result.error).toContain("has neither. Install lsof");
    });

    test("an old dario answering instead of the new one is a failure, not a success", async () => {
        const f = fakeDeps(
            { 7: { command: "dario proxy", port: 3456 } },
            { running: "6.12.3", spawnedQuits: true },
        );
        const original = f.deps.stop;
        f.deps.stop = (pid) => {
            original(pid);
            f.bringBack("6.12.3");
        };
        const result = await restartDarioProxy("http://localhost:3456", f.deps);
        expect(result.ok).toBe(false);
        expect(!result.ok && result.error).toContain(
            "dario 6.12.3 still answers instead of the installed 6.32.2.",
        );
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
        const f = fakeDeps({}, { running: null });
        const result = await restartDarioProxy("http://localhost:3456", f.deps);
        expect(result.ok && result.note).toBe("dario 6.32.2 started (`dario proxy`).");
        expect(f.spawned).toEqual([["/usr/local/bin/dario", "proxy"]]);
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
