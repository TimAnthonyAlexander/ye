// Claude models call these tools with Claude Code's parameter names whatever
// schema they are handed, and repeat the wrong name after an error that spells
// out the right one — Read was called with `file_path` four times in one turn.
// Where our name differs from Claude Code's, theirs is folded onto ours before
// the permission gate or the tool reads the args. Tools whose names already
// agree (Bash, Glob, WebFetch, WebSearch, TaskOutput, KillAgent) are absent; an
// extra key Claude Code has and we don't is dropped by validateArgs.
const ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    Read: { file_path: "path" },
    Edit: { file_path: "path" },
    Write: { file_path: "path" },
    // `include` is Claude Code's retired name for `glob`. Dropping it would search
    // every file and report matches the model filtered out.
    Grep: { "-i": "case_insensitive", include: "glob" },
    Task: { subagent_type: "kind" },
    Skill: { skill: "command" },
    BashOutput: { shell_id: "bash_id", task_id: "bash_id" },
    KillShell: { shell_id: "bash_id", task_id: "bash_id" },
    // Claude Code's Monitor streams a long-running `command`; ours polls a
    // `condition` until it exits 0. The rename is the closest fit, and a command
    // that never exits fails loudly as `broken` after three poll timeouts.
    Monitor: { command: "condition", description: "reason" },
};

interface Conversion {
    readonly to: string;
    readonly convert: (value: unknown) => unknown;
}

const msToSec = (value: unknown): unknown => {
    const n = typeof value === "string" ? Number(value.trim()) : value;
    if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return value;
    return Math.max(1, Math.ceil(n / 1000));
};

// Keys whose value changes unit as well as name, so a plain rename would hand
// the tool a number three orders of magnitude off.
const CONVERSIONS: Readonly<Record<string, Readonly<Record<string, Conversion>>>> = {
    Monitor: { timeout_ms: { to: "giveUpAfterSec", convert: msToSec } },
};

export const applyArgAliases = <T extends { readonly name: string; readonly args: unknown }>(
    call: T,
): T => {
    const table = ALIASES[call.name];
    const conversions = CONVERSIONS[call.name];
    if (table === undefined && conversions === undefined) return call;
    const args = call.args;
    if (typeof args !== "object" || args === null) return call;

    let next: Record<string, unknown> | undefined;
    for (const [alias, canonical] of Object.entries(table ?? {})) {
        const current = next ?? (args as Record<string, unknown>);
        if (!(alias in current) || canonical in current) continue;
        next = { ...current };
        next[canonical] = next[alias];
        delete next[alias];
    }
    for (const [alias, { to, convert }] of Object.entries(conversions ?? {})) {
        const current = next ?? (args as Record<string, unknown>);
        if (!(alias in current) || to in current) continue;
        next = { ...current };
        next[to] = convert(next[alias]);
        delete next[alias];
    }
    return next === undefined ? call : { ...call, args: next };
};
