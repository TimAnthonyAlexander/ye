import { readFileSync } from "node:fs";
import { hasClaudeLogin } from "./accounts.ts";
import {
    DARIO_BINARY,
    defaultWhich,
    probeDario,
    proxyArgs,
    spawnDetached,
    type DetachedSpawn,
    type ProbeResult,
    type Which,
} from "./install.ts";
import { adminEnv, adminTokenFor, primeAccounts } from "./prime.ts";
import { readDarioVersion } from "./upgrade.ts";

export interface Service {
    readonly unit: string;
    // A `systemctl --user` unit rather than a system one.
    readonly user: boolean;
}

export interface RestartDeps {
    // PIDs listening on the TCP port; null when neither lsof nor ss exists.
    listeners(port: number): readonly number[] | null;
    // The command line a process runs, or null when it is gone.
    commandOf(pid: number): string | null;
    parentOf(pid: number): number | null;
    // The systemd unit a process runs under, or null.
    serviceOf(pid: number): Service | null;
    restartService(service: Service): { readonly ok: boolean; readonly error?: string };
    stop(pid: number): void;
    alive(pid: number): boolean;
    probe(baseUrl: string): Promise<ProbeResult>;
    // The version of the dario binary on PATH, the one a restart starts.
    installedVersion(): Promise<string | null>;
    spawn: DetachedSpawn;
    which: Which;
    claudeLogin(): boolean;
    adminToken(): string | null;
    prime(baseUrl: string, token: string): Promise<string | null>;
    sleep(ms: number): Promise<void>;
}

const run = (cmd: readonly string[]): string => {
    try {
        const out = Bun.spawnSync({ cmd: [...cmd], stdio: ["ignore", "pipe", "ignore"] });
        return out.exitCode === 0 ? out.stdout.toString().trim() : "";
    } catch {
        return "";
    }
};

const pidsOf = (lines: string): number[] =>
    lines
        .split("\n")
        .map((line) => Number(line.trim()))
        .filter((pid) => Number.isInteger(pid) && pid > 0);

// `ss -ltnp` where there is no lsof (a minimal Linux server):
// LISTEN 0 512 127.0.0.1:3456 0.0.0.0:* users:(("bun",pid=2532027,fd=14))
export const listenersFromSs = (output: string, port: number): number[] => {
    const pids: number[] = [];
    for (const line of output.split("\n")) {
        const local = line.trim().split(/\s+/)[3];
        if (local === undefined || !local.endsWith(`:${port}`)) continue;
        for (const m of line.matchAll(/pid=(\d+)/g)) pids.push(Number(m[1]));
    }
    return pids;
};

// The unit from /proc/<pid>/cgroup, e.g. `0::/system.slice/dario.service`.
export const serviceFromCgroup = (cgroup: string): Service | null => {
    for (const line of cgroup.split("\n")) {
        const path = line.split(":").slice(2).join(":");
        const unit = path
            .split("/")
            .filter((part) => part.endsWith(".service") && !part.startsWith("user@"))
            .at(-1);
        if (unit !== undefined) return { unit, user: path.includes("/user@") };
    }
    return null;
};

export const defaultRestartDeps: RestartDeps = {
    listeners: (port) => {
        if (Bun.which("lsof") !== null) {
            return pidsOf(run(["lsof", "-nP", `-tiTCP:${port}`, "-sTCP:LISTEN"]));
        }
        if (Bun.which("ss") !== null) return listenersFromSs(run(["ss", "-ltnp"]), port);
        return null;
    },
    commandOf: (pid) => run(["ps", "-o", "args=", "-p", String(pid)]) || null,
    parentOf: (pid) => {
        const ppid = Number(run(["ps", "-o", "ppid=", "-p", String(pid)]));
        return Number.isInteger(ppid) && ppid > 1 ? ppid : null;
    },
    serviceOf: (pid) => {
        if (process.platform !== "linux") return null;
        try {
            return serviceFromCgroup(readFileSync(`/proc/${pid}/cgroup`, "utf8"));
        } catch {
            return null;
        }
    },
    restartService: (service) => {
        try {
            const out = Bun.spawnSync({
                cmd: ["systemctl", ...(service.user ? ["--user"] : []), "restart", service.unit],
                stdio: ["ignore", "ignore", "pipe"],
            });
            return out.exitCode === 0
                ? { ok: true }
                : { ok: false, error: out.stderr.toString().trim() };
        } catch (e) {
            return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
    },
    stop: (pid) => {
        try {
            process.kill(pid, "SIGTERM");
        } catch {
            // Already gone.
        }
    },
    alive: (pid) => {
        try {
            process.kill(pid, 0);
            return true;
        } catch {
            return false;
        }
    },
    probe: (baseUrl) => probeDario(baseUrl),
    installedVersion: () => readDarioVersion(),
    spawn: spawnDetached,
    which: defaultWhich,
    claudeLogin: () => hasClaudeLogin(),
    adminToken: () => adminTokenFor(),
    prime: (baseUrl, token) => primeAccounts(baseUrl, token),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

const isDarioProxy = (command: string | null): boolean =>
    command !== null && /\bdario\b/.test(command) && /\sproxy(\s|$)/.test(command);

// The arguments a running proxy was started with, from `proxy` on. ps prints
// the command line without its quoting, so a flag value with a space in it
// would split; dario's flags take none.
export const proxyArgsOf = (command: string): readonly string[] | null => {
    const words = command.trim().split(/\s+/);
    const at = words.indexOf("proxy");
    return at === -1 ? null : words.slice(at);
};

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const STOP_WAIT_MS = 15_000;
const START_WAIT_MS = 20_000;
const POLL_MS = 250;

export type RestartResult =
    | { readonly ok: true; readonly note: string }
    | { readonly ok: false; readonly error: string };

const findCommand = (port: number): string => `sudo lsof -nP -iTCP:${port} -sTCP:LISTEN`;

// Waits for a dario to answer. `expect` is the version that should: an older
// one answering means the new one saw the port taken and quit.
const waitForAnswer = async (
    baseUrl: string,
    deps: RestartDeps,
    expect: string | null,
): Promise<
    | { readonly ok: true; readonly version?: string }
    | { readonly ok: false; readonly error: string; readonly stale: boolean }
> => {
    for (let poll = 0; ; poll++) {
        const probe = await deps.probe(baseUrl);
        const right = expect === null || probe.version === undefined || probe.version === expect;
        if (probe.status !== "unreachable" && right) {
            return { ok: true, ...(probe.version !== undefined ? { version: probe.version } : {}) };
        }
        if (poll * POLL_MS >= START_WAIT_MS) {
            const stale = probe.status !== "unreachable";
            return {
                ok: false,
                stale,
                error: stale
                    ? `dario ${probe.version} still answers instead of the installed ${expect}.`
                    : "dario was started but did not answer within 20s.",
            };
        }
        await deps.sleep(POLL_MS);
    }
};

// Restarts the dario proxy on the configured port so it serves Claude accounts
// added or removed on disk (dario reads them once, at startup) and runs the
// installed version. A systemd service is restarted through systemd, which
// would otherwise bring its own copy back and fight Ye's for the port. Any
// other dario is stopped with SIGTERM (it finishes requests in flight) and
// started again, detached, with the arguments it had.
export const restartDarioProxy = async (
    baseUrl: string,
    deps: RestartDeps = defaultRestartDeps,
): Promise<RestartResult> => {
    if (process.platform === "win32") {
        return { ok: false, error: "Restarting dario from Ye works on macOS and Linux only." };
    }
    const url = new URL(baseUrl);
    if (!LOOPBACK.has(url.hostname)) {
        return { ok: false, error: `dario runs on ${url.host}, not on this machine.` };
    }
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    const binary = deps.which(DARIO_BINARY);
    if (binary === null) return { ok: false, error: "dario is not installed." };

    const before = await deps.probe(baseUrl);
    const pids = deps.listeners(port);
    if (pids === null) {
        return {
            ok: false,
            error: "Ye finds dario's process with lsof or ss, and this machine has neither. Install lsof (apt install lsof).",
        };
    }
    // Something answers that lsof cannot see: another user's process, or one in
    // a container. A new dario would only find the port taken and quit.
    if (pids.length === 0 && before.status !== "unreachable") {
        const which = before.version !== undefined ? `dario ${before.version}` : "A dario";
        return {
            ok: false,
            error: `${which} answers at ${url.host}, but Ye cannot see its process: it runs as another user or in a container. Find it with \`${findCommand(port)}\`, stop it, then /dario restart starts the installed one.`,
        };
    }

    let args: readonly string[] | null = null;
    const stopping: number[] = [];
    for (const pid of pids) {
        const command = deps.commandOf(pid);
        if (!isDarioProxy(command)) {
            return {
                ok: false,
                error: `Port ${port} is used by another program (${command ?? `pid ${pid}`}), not dario.`,
            };
        }
        args ??= proxyArgsOf(command!);
        stopping.push(pid);
        // Under Node, dario relaunches itself under Bun and the wrapper stays.
        const parent = deps.parentOf(pid);
        if (parent !== null && isDarioProxy(deps.commandOf(parent))) stopping.push(parent);
    }

    const installed = await deps.installedVersion();
    const service = stopping.map((pid) => deps.serviceOf(pid)).find((s) => s !== null) ?? null;
    if (service !== null) {
        const restarted = deps.restartService(service);
        if (!restarted.ok) {
            const cmd = `systemctl${service.user ? " --user" : ""} restart ${service.unit}`;
            return {
                ok: false,
                error: `dario runs as the systemd service ${service.unit}, and \`${cmd}\` failed${restarted.error ? `: ${restarted.error}` : ""}. Run it with sudo.`,
            };
        }
        // The unit starts whatever binary it names, not necessarily the one on PATH.
        const answered = await waitForAnswer(baseUrl, deps, null);
        if (!answered.ok) return { ok: false, error: answered.error };
        const version = answered.version !== undefined ? ` ${answered.version}` : "";
        return { ok: true, note: `dario${version} restarted through systemd (${service.unit}).` };
    }

    for (const pid of stopping) deps.stop(pid);
    for (let poll = 0; stopping.some((pid) => deps.alive(pid)); poll++) {
        if (poll * POLL_MS >= STOP_WAIT_MS) {
            return { ok: false, error: "dario did not stop within 15s. Try again in a moment." };
        }
        await deps.sleep(POLL_MS);
    }

    const startArgs = args ?? proxyArgs(deps.claudeLogin());
    const token = deps.adminToken();
    deps.spawn([binary, ...startArgs], adminEnv(token));
    const answered = await waitForAnswer(baseUrl, deps, installed);
    if (!answered.ok) {
        return {
            ok: false,
            error: answered.stale
                ? `${answered.error} Something started the old one again before Ye could; find it with \`${findCommand(port)}\`.`
                : answered.error,
        };
    }
    const version = answered.version !== undefined ? ` ${answered.version}` : "";
    const how = `\`dario ${startArgs.join(" ")}\``;
    const done = stopping.length > 0 ? "restarted" : "started";
    const primed = token === null ? null : await deps.prime(baseUrl, token);
    return {
        ok: true,
        note: `dario${version} ${done} (${how}).${primed === null ? "" : `\n${primed}`}`,
    };
};
