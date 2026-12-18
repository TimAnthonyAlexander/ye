import { hasClaudeLogin } from "./accounts.ts";
import {
    DARIO_BINARY,
    defaultWhich,
    probeDario,
    proxyArgs,
    type DetachedSpawn,
    type ProbeResult,
    type Which,
} from "./install.ts";

export interface RestartDeps {
    // PIDs listening on the TCP port.
    listeners(port: number): readonly number[];
    // The command line a process runs, or null when it is gone.
    commandOf(pid: number): string | null;
    parentOf(pid: number): number | null;
    stop(pid: number): void;
    alive(pid: number): boolean;
    probe(baseUrl: string): Promise<ProbeResult>;
    spawn: DetachedSpawn;
    which: Which;
    claudeLogin(): boolean;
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

const defaultSpawn: DetachedSpawn = (argv) => {
    const [command, ...args] = argv;
    if (command === undefined) return;
    // Detached: the proxy has to outlive Ye.
    Bun.spawn({
        cmd: [command, ...args],
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        detached: true,
    }).unref();
};

export const defaultRestartDeps: RestartDeps = {
    listeners: (port) =>
        run(["lsof", "-nP", `-tiTCP:${port}`, "-sTCP:LISTEN"])
            .split("\n")
            .map((line) => Number(line.trim()))
            .filter((pid) => Number.isInteger(pid) && pid > 0),
    commandOf: (pid) => run(["ps", "-o", "args=", "-p", String(pid)]) || null,
    parentOf: (pid) => {
        const ppid = Number(run(["ps", "-o", "ppid=", "-p", String(pid)]));
        return Number.isInteger(ppid) && ppid > 1 ? ppid : null;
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
    spawn: defaultSpawn,
    which: defaultWhich,
    claudeLogin: () => hasClaudeLogin(),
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

// Stops whatever dario proxy listens on the configured port and starts it again
// with the same arguments, so Claude accounts added or removed on disk are
// served (dario reads them once, at startup). SIGTERM lets it finish the
// requests in flight. Whoever started it, a supervisor may bring it back first;
// then the new `dario proxy` sees one answering and leaves it be.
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

    const pids = deps.listeners(port);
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

    for (const pid of stopping) deps.stop(pid);
    const stopDeadline = Date.now() + STOP_WAIT_MS;
    while (stopping.some((pid) => deps.alive(pid))) {
        if (Date.now() > stopDeadline) {
            return { ok: false, error: "dario did not stop within 15s. Try again in a moment." };
        }
        await deps.sleep(POLL_MS);
    }

    const startArgs = args ?? proxyArgs(deps.claudeLogin());
    deps.spawn([binary, ...startArgs]);
    const startDeadline = Date.now() + START_WAIT_MS;
    for (;;) {
        const probe = await deps.probe(baseUrl);
        if (probe.status !== "unreachable") {
            return {
                ok: true,
                note:
                    stopping.length > 0
                        ? `dario restarted (\`dario ${startArgs.join(" ")}\`).`
                        : `dario was not running; started it (\`dario ${startArgs.join(" ")}\`).`,
            };
        }
        if (Date.now() > startDeadline) {
            return { ok: false, error: "dario was started but did not answer within 20s." };
        }
        await deps.sleep(POLL_MS);
    }
};
