import { realpathSync } from "node:fs";
import { type Runner, spawnRunner } from "../lsp/install/installer.ts";
import { DARIO_BINARY, DARIO_PACKAGE, defaultWhich, type Which } from "./install.ts";

// dario serves a new Claude model only once its built-in Claude Code template
// knows it: Opus 5.5 answered 400 through every dario before 6.10.4. 6.23.5 is
// the release whose bundled catalogue carries Fable 5.2, Sonnet 5.5 and Haiku
// 5.5, the newest ids in Ye's registry, so anything older is offered an upgrade.
export const MIN_DARIO_VERSION = "6.23.5";

const VERSION_TIMEOUT_MS = 30_000;
const UPGRADE_TIMEOUT_MS = 300_000;
const OUTPUT_CAP = 16_000;

export const parseVersion = (text: string): readonly [number, number, number] | null => {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(text);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

export const isOlderThan = (version: string, minimum: string): boolean => {
    const a = parseVersion(version);
    const b = parseVersion(minimum);
    if (a === null || b === null) return false;
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) return (a[i] ?? 0) < (b[i] ?? 0);
    }
    return false;
};

export type Realpath = (path: string) => string;

const defaultRealpath: Realpath = (path) => {
    try {
        return realpathSync(path);
    } catch {
        return path;
    }
};

export type InstallKind = "brew" | "npm" | "bun";

// Where the binary *resolves* to decides the owner, not where it sits on PATH.
// An npm global install under Homebrew's node also lands in /opt/homebrew/bin,
// as a symlink into /opt/homebrew/lib/node_modules — only a formula resolves
// into a Cellar. Upgrading a formula install through npm would leave two copies
// fighting over the same `dario` on PATH.
export const installKindOf = (resolved: string): InstallKind => {
    if (/[/\\]Cellar[/\\]dario[/\\]/.test(resolved)) return "brew";
    if (/[/\\]\.bun[/\\]/.test(resolved)) return "bun";
    return "npm";
};

export interface UpgradePlan {
    readonly kind: InstallKind;
    readonly argv: readonly string[];
    readonly removal: string;
}

// npm installs go through `dario upgrade`, which is the documented path and
// itself a thin wrapper over `npm install -g @askalf/dario@latest` with a
// pre-flight. A bun install would make that wrapper reach for an npm that may
// not exist, so it upgrades the way it was installed.
export const upgradePlan = (
    which: Which = defaultWhich,
    realpath: Realpath = defaultRealpath,
): UpgradePlan | null => {
    const path = which(DARIO_BINARY);
    if (path === null) return null;
    const kind = installKindOf(realpath(path));
    if (kind === "brew") {
        return { kind, argv: ["brew", "upgrade", "dario"], removal: "brew uninstall dario" };
    }
    if (kind === "bun") {
        return {
            kind,
            argv: ["bun", "install", "-g", `${DARIO_PACKAGE}@latest`],
            removal: `bun remove -g ${DARIO_PACKAGE}`,
        };
    }
    return { kind, argv: [path, "upgrade"], removal: `npm uninstall -g ${DARIO_PACKAGE}` };
};

export const renderUpgradeCommand = (plan: UpgradePlan): string =>
    plan.argv[0] === "brew" || plan.argv[0] === "bun"
        ? plan.argv.join(" ")
        : `${DARIO_BINARY} ${plan.argv.slice(1).join(" ")}`;

export interface VersionOptions {
    readonly which?: Which;
    readonly run?: Runner;
}

export const readDarioVersion = async (opts: VersionOptions = {}): Promise<string | null> => {
    const path = (opts.which ?? defaultWhich)(DARIO_BINARY);
    if (path === null) return null;
    try {
        const result = await (opts.run ?? spawnRunner)(
            {
                argv: [path, "--version"],
                env: {},
                cwd: process.cwd(),
                timeoutMs: VERSION_TIMEOUT_MS,
            },
            () => {},
        );
        if (result.code !== 0) return null;
        const v = parseVersion(result.output);
        return v === null ? null : v.join(".");
    } catch {
        return null;
    }
};

export interface UpgradeResult {
    readonly ok: boolean;
    readonly version?: string;
    readonly output: string;
    readonly error?: string;
}

const capped = (output: string): string =>
    output.length > OUTPUT_CAP ? `…\n${output.slice(output.length - OUTPUT_CAP)}` : output;

export const upgradeDario = async (
    plan: UpgradePlan,
    opts: VersionOptions & { onProgress?: (line: string) => void } = {},
): Promise<UpgradeResult> => {
    const run = opts.run ?? spawnRunner;
    const progress = opts.onProgress ?? ((): void => {});
    progress(`$ ${renderUpgradeCommand(plan)}`);
    const result = await run(
        { argv: plan.argv, env: {}, cwd: process.cwd(), timeoutMs: UPGRADE_TIMEOUT_MS },
        progress,
    );
    if (result.timedOut) {
        return { ok: false, output: capped(result.output), error: "upgrade timed out" };
    }
    if (result.code !== 0) {
        return {
            ok: false,
            output: capped(result.output),
            error: `${renderUpgradeCommand(plan)} exited ${result.code}`,
        };
    }
    const version = await readDarioVersion(opts);
    return version === null
        ? { ok: true, output: capped(result.output) }
        : { ok: true, version, output: capped(result.output) };
};
