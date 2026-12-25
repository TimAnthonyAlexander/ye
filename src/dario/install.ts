import { type Runner, spawnRunner } from "../lsp/install/installer.ts";

export const DARIO_PACKAGE = "@askalf/dario";
export const DARIO_BINARY = "dario";

const INSTALL_TIMEOUT_MS = 300_000;
const PROBE_TIMEOUT_MS = 30_000;
const HEALTH_TIMEOUT_MS = 1_500;
const OUTPUT_CAP = 16_000;

export type Which = (binary: string) => string | null;

export const defaultWhich: Which = (binary) =>
    Bun.which(binary, { PATH: process.env["PATH"] ?? "" });

export const isDarioInstalled = (which: Which = defaultWhich): boolean =>
    which(DARIO_BINARY) !== null;

// npm is the documented path and what `dario upgrade` itself runs, so a bun
// install would leave the two package managers fighting over the same binary.
// bun is only the fallback for a machine with no npm at all.
export const installCommand = (which: Which = defaultWhich): readonly string[] =>
    which("npm") !== null
        ? ["npm", "install", "-g", DARIO_PACKAGE]
        : ["bun", "install", "-g", DARIO_PACKAGE];

export const renderInstallCommand = (which: Which = defaultWhich): string =>
    installCommand(which).join(" ");

export interface InstallOptions {
    readonly run?: Runner;
    readonly which?: Which;
    readonly onProgress?: (line: string) => void;
    readonly timeoutMs?: number;
}

export interface DarioInstallResult {
    readonly ok: boolean;
    readonly path?: string;
    readonly output: string;
    readonly error?: string;
}

const capped = (output: string): string =>
    output.length > OUTPUT_CAP ? `…\n${output.slice(output.length - OUTPUT_CAP)}` : output;

export const installDario = async (opts: InstallOptions = {}): Promise<DarioInstallResult> => {
    const which = opts.which ?? defaultWhich;
    const run = opts.run ?? spawnRunner;
    const progress = opts.onProgress ?? ((): void => {});

    if (which("npm") === null && which("bun") === null) {
        return {
            ok: false,
            output: "",
            error: "No node package manager found. Install Node.js (which ships npm) or Bun (https://bun.sh) first.",
        };
    }

    const argv = installCommand(which);
    progress(`$ ${argv.join(" ")}`);
    const result = await run(
        {
            argv,
            env: {},
            cwd: process.cwd(),
            timeoutMs: opts.timeoutMs ?? INSTALL_TIMEOUT_MS,
        },
        progress,
    );

    if (result.timedOut) {
        return { ok: false, output: capped(result.output), error: "install timed out" };
    }
    if (result.code !== 0) {
        return {
            ok: false,
            output: capped(result.output),
            error: `${argv[0]} exited ${result.code}`,
        };
    }

    // A package manager can exit 0 and still leave nothing runnable behind —
    // reporting success there hands the user a provider that dies on first use.
    const path = which(DARIO_BINARY);
    if (path === null) {
        return {
            ok: false,
            output: capped(result.output),
            error: `${DARIO_PACKAGE} installed but \`${DARIO_BINARY}\` is not on PATH`,
        };
    }
    progress(`$ ${DARIO_BINARY} --version`);
    const probe = await run(
        { argv: [path, "--version"], env: {}, cwd: process.cwd(), timeoutMs: PROBE_TIMEOUT_MS },
        progress,
    );
    if (probe.code !== 0) {
        return {
            ok: false,
            output: capped(`${result.output}\n${probe.output}`),
            error: `\`${DARIO_BINARY} --version\` exited ${probe.code}`,
        };
    }

    return { ok: true, path, output: capped(result.output) };
};

export type DarioStatus = "running" | "degraded" | "unreachable";

export interface ProbeResult {
    readonly status: DarioStatus;
    // Rendered from /health's `oauth` + `expiresIn`, which is where dario puts
    // the operator-facing reason ("all tokens expired — run `dario login`").
    readonly detail?: string;
    // The version the running proxy was started from. dario binds it at import,
    // so after an upgrade this keeps reporting the old one until a restart —
    // which is exactly what tells Ye the new template is not live yet.
    readonly version?: string;
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

interface HealthBody {
    readonly detail?: string;
    readonly version?: string;
}

const readHealth = async (res: Response): Promise<HealthBody> => {
    try {
        const body = (await res.json()) as {
            oauth?: unknown;
            expiresIn?: unknown;
            version?: unknown;
        };
        const parts: string[] = [];
        if (typeof body.oauth === "string") parts.push(body.oauth);
        if (typeof body.expiresIn === "string") parts.push(body.expiresIn);
        return {
            ...(parts.length > 0 ? { detail: parts.join(" — ") } : {}),
            ...(typeof body.version === "string" ? { version: body.version } : {}),
        };
    } catch {
        return {};
    }
};

export const probeDario = async (
    baseUrl: string,
    opts: { fetch?: Fetcher; timeoutMs?: number } = {},
): Promise<ProbeResult> => {
    const f = opts.fetch ?? ((url, init) => fetch(url, init));
    try {
        const res = await f(`${baseUrl}/health`, {
            signal: AbortSignal.timeout(opts.timeoutMs ?? HEALTH_TIMEOUT_MS),
        });
        const health = await readHealth(res);
        const version = health.version !== undefined ? { version: health.version } : {};
        if (res.ok) return { status: "running", ...version };
        return {
            status: "degraded",
            ...(health.detail !== undefined ? { detail: health.detail } : {}),
            ...version,
        };
    } catch {
        return { status: "unreachable" };
    }
};

export interface SpawnedProxy {
    readonly ok: boolean;
    readonly error?: string;
}

// `env` is added to Ye's own environment.
export type DetachedSpawn = (
    argv: readonly string[],
    env: Readonly<Record<string, string>>,
) => void;

export const spawnDetached: DetachedSpawn = (argv, env) => {
    const [command, ...args] = argv;
    if (command === undefined) return;
    // Detached and unref'd on purpose: the proxy is a daemon the user also
    // drives from their own shell, so it must outlive this Ye session rather
    // than dying with it.
    const proc = Bun.spawn({
        cmd: [command, ...args],
        env: { ...process.env, ...env },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        detached: process.platform !== "win32",
    });
    proc.unref();
};

// `--no-claude-auth` is for a proxy that serves only a ChatGPT plan: dario then
// never loads or refreshes a Claude token, so it cannot rotate the refresh token
// out from under a Claude Code running on the same machine.
export const proxyArgs = (claudeAuth: boolean): readonly string[] =>
    claudeAuth ? ["proxy"] : ["proxy", "--no-claude-auth"];

export const startDarioProxy = (
    opts: {
        which?: Which;
        spawn?: DetachedSpawn;
        claudeAuth?: boolean;
        env?: Readonly<Record<string, string>>;
    } = {},
): SpawnedProxy => {
    const which = opts.which ?? defaultWhich;
    const path = which(DARIO_BINARY);
    if (path === null) return { ok: false, error: `\`${DARIO_BINARY}\` is not on PATH` };
    try {
        (opts.spawn ?? spawnDetached)(
            [path, ...proxyArgs(opts.claudeAuth !== false)],
            opts.env ?? {},
        );
        return { ok: true };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
};

// --no-proxy because Ye starts the daemon itself; a bare `dario login` would
// authenticate and then block forever serving the proxy in the foreground.
export const LOGIN_ARGS: readonly string[] = ["login", "--no-proxy"];

export type ForegroundRunner = (argv: readonly string[]) => number | null;

export const defaultForegroundRunner: ForegroundRunner = (argv) => {
    const [command, ...args] = argv;
    if (command === undefined) return null;
    try {
        return Bun.spawnSync({ cmd: [command, ...args], stdio: ["inherit", "inherit", "inherit"] })
            .exitCode;
    } catch {
        return null;
    }
};

// The ChatGPT sign-in: prints an authorize URL and reads the pasted-back
// redirect URL on the tty. It never starts a proxy, so it needs no --no-proxy.
export const ADD_CHATGPT_ARGS: readonly string[] = ["add", "altman"];

export interface ForegroundOptions {
    readonly which?: Which;
    readonly foreground?: ForegroundRunner;
}

export const runForeground = (
    args: readonly string[],
    label: string,
    opts: ForegroundOptions = {},
): { ok: boolean; error?: string } => {
    const which = opts.which ?? defaultWhich;
    const path = which(DARIO_BINARY);
    if (path === null) return { ok: false, error: `\`${DARIO_BINARY}\` is not on PATH` };
    const code = (opts.foreground ?? defaultForegroundRunner)([path, ...args]);
    if (code === null) return { ok: false, error: `could not run \`${label}\`` };
    if (code !== 0) return { ok: false, error: `\`${label}\` exited ${code}` };
    return { ok: true };
};

export const loginDario = (opts: ForegroundOptions = {}): { ok: boolean; error?: string } =>
    runForeground(LOGIN_ARGS, `${DARIO_BINARY} login`, opts);

export const addChatGptAccount = (opts: ForegroundOptions = {}): { ok: boolean; error?: string } =>
    runForeground(ADD_CHATGPT_ARGS, `${DARIO_BINARY} add altman`, opts);
