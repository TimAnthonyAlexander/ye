import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { SHELL_SNAPSHOTS_DIR } from "../../storage/paths.ts";
import { killGroup } from "./kill.ts";

export type ShellKind = "zsh" | "bash";

export interface UserShell {
    readonly path: string;
    readonly kind: ShellKind;
}

// Claude Code's rule: the user's $SHELL when it is zsh or bash, else plain sh.
// fish, nu and friends do not take the POSIX syntax the model writes.
export const userShell = (): UserShell | null => {
    if (process.platform === "win32") return null;
    const path = process.env.SHELL ?? "";
    const kind = basename(path);
    if ((kind !== "zsh" && kind !== "bash") || !existsSync(path)) return null;
    return { path, kind };
};

const SNAPSHOT_TIMEOUT_MS = 10_000;

// Functions before aliases: `typeset -f` prints bodies with aliases already
// expanded, so sourcing the aliases first would expand `ls='ls -G'` twice.
const DUMP: Record<ShellKind, string> = {
    zsh: 'typeset -f > "$1" && alias -L >> "$1"',
    bash: 'declare -f > "$1" && alias -p >> "$1"',
};

// One interactive shell per process reads the user's rc files and writes their
// functions and aliases to a file; every command then sources that file instead
// of paying for the whole rc (oh-my-zsh, p10k) on each run. It lives under ~/.ye
// because a shared /tmp would let another user plant the file Ye sources, and
// lands by rename so a second Ye process never sources it half-written.
const createSnapshot = async (shell: UserShell): Promise<string | null> => {
    const file = join(SHELL_SNAPSHOTS_DIR, `${shell.kind}.sh`);
    const partial = `${file}.${process.pid}.tmp`;
    try {
        mkdirSync(SHELL_SNAPSHOTS_DIR, { recursive: true, mode: 0o700 });
        const proc = Bun.spawn({
            cmd: [shell.path, "-i", "-c", DUMP[shell.kind], shell.kind, partial],
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
            // A new session has no controlling terminal, so an rc that draws to
            // /dev/tty (p10k's instant prompt) cannot draw into Ye's screen.
            detached: true,
        });
        const timer = setTimeout(() => killGroup(proc, "SIGKILL"), SNAPSHOT_TIMEOUT_MS);
        const code = await proc.exited;
        clearTimeout(timer);
        if (code !== 0) {
            rmSync(partial, { force: true });
            return null;
        }
        renameSync(partial, file);
        return file;
    } catch {
        rmSync(partial, { force: true });
        return null;
    }
};

let snapshot: Promise<string | null> | undefined;

const shellSnapshot = (shell: UserShell): Promise<string | null> =>
    (snapshot ??= createSnapshot(shell));

const quote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

// `eval` makes the shell parse the command after the snapshot has defined the
// aliases; parsed in the same `-c` string, they would not expand.
export const buildShellArgv = (
    shell: UserShell,
    snapshotPath: string | null,
    command: string,
): string[] => {
    if (snapshotPath === null) return [shell.path, "-c", command];
    const expand = shell.kind === "bash" ? "shopt -s expand_aliases; " : "";
    return [
        shell.path,
        "-c",
        `${expand}source ${quote(snapshotPath)} 2>/dev/null; eval ${quote(command)}`,
    ];
};

export const shellCommand = async (command: string): Promise<string[]> => {
    if (process.platform === "win32") {
        return [process.env.ComSpec ?? "cmd.exe", "/d", "/s", "/c", command];
    }
    const shell = userShell();
    if (shell === null) return ["sh", "-c", command];
    return buildShellArgv(shell, await shellSnapshot(shell), command);
};
