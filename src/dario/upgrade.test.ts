import { describe, expect, test } from "bun:test";
import type { RunRequest, Runner } from "../lsp/install/installer.ts";
import type { Which } from "./install.ts";
import {
    installKindOf,
    isOlderThan,
    MIN_DARIO_VERSION,
    readDarioVersion,
    renderUpgradeCommand,
    upgradeDario,
    upgradePlan,
} from "./upgrade.ts";

const which =
    (found: Record<string, string>): Which =>
    (binary) =>
        found[binary] ?? null;

const runnerOf = (outputs: readonly { code: number; output: string }[]) => {
    const calls: RunRequest[] = [];
    let i = 0;
    const run: Runner = async (request) => {
        calls.push(request);
        const next = outputs[i] ?? { code: 0, output: "" };
        i += 1;
        return { ...next, timedOut: false };
    };
    return { calls, run };
};

describe("isOlderThan", () => {
    test("compares numerically, not lexically", () => {
        expect(isOlderThan("6.12.3", MIN_DARIO_VERSION)).toBe(true);
        expect(isOlderThan("6.9.99", "6.10.0")).toBe(true);
        expect(isOlderThan("6.23.5", MIN_DARIO_VERSION)).toBe(true);
        expect(isOlderThan("6.30.5", MIN_DARIO_VERSION)).toBe(false);
        expect(isOlderThan("6.32.2", MIN_DARIO_VERSION)).toBe(false);
        expect(isOlderThan("7.0.0", MIN_DARIO_VERSION)).toBe(false);
    });

    test("an unparsable version is never called old", () => {
        expect(isOlderThan("unknown", MIN_DARIO_VERSION)).toBe(false);
    });
});

describe("installKindOf", () => {
    test("only a Cellar path is a Homebrew formula", () => {
        expect(installKindOf("/opt/homebrew/Cellar/dario/6.30.5/libexec/bin/dario")).toBe("brew");
        // npm -g under Homebrew's node: same bin dir, but it resolves into
        // lib/node_modules and npm owns it.
        expect(installKindOf("/opt/homebrew/lib/node_modules/@askalf/dario/dist/cli.js")).toBe(
            "npm",
        );
        expect(installKindOf("/usr/local/lib/node_modules/@askalf/dario/dist/cli.js")).toBe("npm");
        expect(
            installKindOf("/Users/u/.bun/install/global/node_modules/@askalf/dario/dist/cli.js"),
        ).toBe("bun");
    });
});

describe("upgradePlan", () => {
    test("a formula install upgrades through brew", () => {
        const plan = upgradePlan(
            which({ dario: "/opt/homebrew/bin/dario" }),
            () => "/opt/homebrew/Cellar/dario/6.12.3/bin/dario",
        );
        expect(plan?.argv).toEqual(["brew", "upgrade", "dario"]);
        expect(plan && renderUpgradeCommand(plan)).toBe("brew upgrade dario");
    });

    test("an npm install upgrades through dario's own upgrade", () => {
        const plan = upgradePlan(
            which({ dario: "/opt/homebrew/bin/dario" }),
            () => "/opt/homebrew/lib/node_modules/@askalf/dario/dist/cli.js",
        );
        expect(plan?.argv).toEqual(["/opt/homebrew/bin/dario", "upgrade"]);
        expect(plan && renderUpgradeCommand(plan)).toBe("dario upgrade");
        expect(plan?.removal).toBe("npm uninstall -g @askalf/dario");
    });

    test("nothing to plan without a binary", () => {
        expect(upgradePlan(which({}), (p) => p)).toBeNull();
    });
});

describe("readDarioVersion", () => {
    test("parses the bare version dario prints", async () => {
        const { run, calls } = runnerOf([{ code: 0, output: "6.12.3\n" }]);
        expect(await readDarioVersion({ which: which({ dario: "/b/dario" }), run })).toBe("6.12.3");
        expect(calls[0]?.argv).toEqual(["/b/dario", "--version"]);
    });

    test("a failing binary reads as unknown", async () => {
        const { run } = runnerOf([{ code: 1, output: "boom" }]);
        expect(await readDarioVersion({ which: which({ dario: "/b/dario" }), run })).toBeNull();
    });
});

describe("upgradeDario", () => {
    test("runs the plan, then re-reads the version", async () => {
        const { run, calls } = runnerOf([
            { code: 0, output: "upgraded" },
            { code: 0, output: "6.30.5" },
        ]);
        const result = await upgradeDario(
            { kind: "brew", argv: ["brew", "upgrade", "dario"], removal: "brew uninstall dario" },
            { which: which({ dario: "/b/dario" }), run },
        );
        expect(result).toMatchObject({ ok: true, version: "6.30.5" });
        expect(calls.map((c) => c.argv[0])).toEqual(["brew", "/b/dario"]);
    });

    test("a failed upgrade names the command", async () => {
        const { run } = runnerOf([{ code: 1, output: "EACCES" }]);
        const result = await upgradeDario(
            { kind: "npm", argv: ["/b/dario", "upgrade"], removal: "x" },
            { which: which({ dario: "/b/dario" }), run },
        );
        expect(result.ok).toBe(false);
        expect(result.error).toBe("dario upgrade exited 1");
    });
});
