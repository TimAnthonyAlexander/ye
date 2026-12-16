import { $ } from "bun";
import type { Config } from "../config/index.ts";
import type { SessionState } from "./state.ts";

export interface GitStatusInjection {
    readonly content: string;
    readonly hash: string;
}

// What the status bar shows: the branch (a short SHA when detached) and
// whether the tree has changes.
export interface GitInfo {
    readonly branch: string;
    readonly dirty: boolean;
}

interface GitSnapshot {
    readonly info: GitInfo;
    // The porcelain entries, without the `##` branch header.
    readonly entries: readonly string[];
}

const GIT_STATUS_UNCHANGED =
    "<system-reminder>git status unchanged since last turn</system-reminder>";

const DETACHED = "HEAD (no branch)";
// An unborn branch: git 2.15 and later say `No commits yet on X`, older
// releases `Initial commit on X`.
const UNBORN = /^(?:No commits yet|Initial commit) on (.+)$/;

// The `##` header of `git status --porcelain --branch`: `main`,
// `main...origin/main [ahead 1]`, `No commits yet on main` (`Initial commit
// on main` before git 2.15), or `HEAD (no branch)`. Null means detached.
export const parseBranchHeader = (header: string): string | null => {
    const body = header.replace(/^## /, "");
    if (body === DETACHED) return null;
    const branch = UNBORN.exec(body)?.[1] ?? body;
    const end = branch.search(/\.\.\.| /);
    return end === -1 ? branch : branch.slice(0, end);
};

const shortSha = async (cwd: string): Promise<string> => {
    try {
        const proc = await $`git -C ${cwd} rev-parse --short HEAD`.quiet().nothrow();
        const sha = proc.stdout.toString().trim();
        return proc.exitCode === 0 && sha.length > 0 ? sha : "HEAD";
    } catch {
        return "HEAD";
    }
};

// One spawn per turn: `--branch` adds the header line to the status the model
// already gets, so the status bar's branch costs nothing extra. Null outside a
// repository.
export const readGitSnapshot = async (cwd: string): Promise<GitSnapshot | null> => {
    try {
        const proc = await $`git -C ${cwd} status --porcelain --branch`.quiet().nothrow();
        if (proc.exitCode !== 0) return null;
        const lines = proc.stdout
            .toString()
            .split("\n")
            .filter((l) => l.length > 0);
        const header = lines[0]?.startsWith("## ") ? lines[0] : null;
        const entries = header === null ? lines : lines.slice(1);
        const branch = header === null ? null : parseBranchHeader(header);
        return {
            info: { branch: branch ?? (await shortSha(cwd)), dirty: entries.length > 0 },
            entries,
        };
    } catch {
        return null;
    }
};

const truncate = (entries: readonly string[], maxLines: number): string => {
    if (entries.length <= maxLines) return entries.join("\n");
    return (
        entries.slice(0, maxLines).join("\n") +
        `\n... (${entries.length - maxLines} more lines truncated)`
    );
};

export const injectGitStatus = async (state: SessionState, config: Config): Promise<void> => {
    const enabled = config.gitStatus?.enabled ?? true;
    if (!enabled) return;
    const maxLines = config.gitStatus?.maxLines ?? 30;

    const snapshot = await readGitSnapshot(state.projectRoot);
    if (snapshot === null) return;
    state.gitInfo = snapshot.info;

    if (snapshot.entries.length === 0) {
        state.history.push({
            role: "user",
            content:
                "<system-reminder>working tree clean (no uncommitted changes)</system-reminder>",
        });
        state.lastGitStatusHash = "";
        return;
    }

    const output = truncate(snapshot.entries, maxLines);
    const hash = Bun.hash(output).toString(16);

    if (hash === state.lastGitStatusHash && state.lastGitStatusHash !== undefined) {
        state.history.push({ role: "user", content: GIT_STATUS_UNCHANGED });
        return;
    }

    state.lastGitStatusHash = hash;

    const body = `git status --porcelain (${maxLines} line limit):\n${output}`;
    state.history.push({
        role: "user",
        content: `<system-reminder>\n${body}\n</system-reminder>`,
    });
};
