import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentSafeAliases, buildShellArgv, type ShellKind } from "./shell.ts";

const run = (argv: readonly string[]): { out: string; code: number } => {
    const r = Bun.spawnSync({ cmd: [...argv], stdout: "pipe", stderr: "pipe" });
    return { out: r.stdout.toString(), code: r.exitCode };
};

describe("agentSafeAliases", () => {
    test("drops aliases that re-run their own command with flags, keeps the rest", () => {
        const dump = [
            "greet () {",
            "\techo hi",
            "}",
            "alias awk='awk -F'",
            "alias sed='sed -r'",
            "alias wc='wc -l'",
            "alias halt='sudo halt'",
            "alias -- ls='ls -lahF --color=auto'",
            "alias cat=bat",
            "alias vi=nvim",
            "alias gs='git status'",
            "alias egrep='grep -E'",
            "alias -g ...=../..",
            "alias -s ts=nvim",
            "alias it='echo '\\''quoted'\\'''",
        ].join("\n");
        expect(agentSafeAliases(dump)).toBe(
            [
                "greet () {",
                "\techo hi",
                "}",
                "alias cat=bat",
                "alias vi=nvim",
                "alias gs='git status'",
                "alias egrep='grep -E'",
                "alias it='echo '\\''quoted'\\'''",
            ].join("\n"),
        );
    });
});

describe("buildShellArgv", () => {
    test("no snapshot runs the command as is", () => {
        expect(buildShellArgv({ path: "/bin/zsh", kind: "zsh" }, null, "ls")).toEqual([
            "/bin/zsh",
            "-c",
            "ls",
        ]);
    });

    const shells: readonly (readonly [ShellKind, string])[] = [
        ["zsh", Bun.which("zsh") ?? ""],
        ["bash", Bun.which("bash") ?? ""],
    ];

    for (const [kind, path] of shells) {
        test.skipIf(path === "")(`${kind}: aliases and functions from the snapshot work`, () => {
            const dir = mkdtempSync(join(tmpdir(), "ye-shell-test-"));
            const snap = join(dir, "snap.sh");
            writeFileSync(snap, "greet() { echo \"hi $1\"; }\nalias ga='echo added'\n");
            const shell = { path, kind };

            expect(run(buildShellArgv(shell, snap, "ga . && greet you")).out).toBe(
                "added .\nhi you\n",
            );
            expect(run(buildShellArgv(shell, snap, `echo 'it'"'"'s' "a  b"`)).out).toBe(
                "it's a  b\n",
            );
            expect(run(buildShellArgv(shell, snap, "exit 3")).code).toBe(3);
            rmSync(dir, { recursive: true, force: true });
        });

        test.skipIf(path === "")(`${kind}: a missing snapshot still runs the command`, () => {
            const argv = buildShellArgv({ path, kind }, "/nonexistent/ye-snap.sh", "echo ok");
            expect(run(argv)).toEqual({ out: "ok\n", code: 0 });
        });
    }
});
