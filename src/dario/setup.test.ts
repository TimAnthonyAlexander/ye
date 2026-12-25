import { describe, expect, test } from "bun:test";
import type { OutputSink, PickerPayload } from "../commands/types.ts";
import type { ChatGptSeat } from "./accounts.ts";
import type { DarioInstallResult, ProbeResult } from "./install.ts";
import { type DarioRuntime, type DarioSurface, ensureDarioReady } from "./setup.ts";
import type { UpgradePlan, UpgradeResult } from "./upgrade.ts";

const BASE = "http://localhost:3456";

interface Harness {
    readonly surface: DarioSurface;
    readonly messages: string[];
    readonly titles: string[];
}

const surfaceOf = (answers: readonly (string | null)[]): Harness => {
    const messages: string[] = [];
    const titles: string[] = [];
    let index = 0;
    const sink: OutputSink = { write: (line) => void messages.push(line), close: () => {} };
    return {
        messages,
        titles,
        surface: {
            pick: async (payload: PickerPayload) => {
                titles.push(payload.title);
                const answer = answers[index] ?? null;
                index += 1;
                return answer;
            },
            addSystemMessage: (text) => void messages.push(text),
            streamOutput: () => sink,
            suspendTty: (fn) => fn(),
        },
    };
};

interface RuntimeSpec {
    readonly installed?: boolean;
    readonly install?: DarioInstallResult;
    readonly probes?: readonly ProbeResult[];
    readonly version?: string | null;
    readonly upgradePlan?: UpgradePlan;
    readonly upgrade?: UpgradeResult;
    readonly claudeLogin?: boolean;
    readonly localChatGpt?: boolean;
    readonly adminToken?: string;
    readonly seats?: readonly (readonly ChatGptSeat[] | null)[];
}

const NPM_PLAN: UpgradePlan = {
    kind: "npm",
    argv: ["/g/bin/dario", "upgrade"],
    removal: "npm uninstall -g @askalf/dario",
};

interface RecordedRuntime {
    readonly rt: DarioRuntime;
    readonly log: string[];
}

const runtimeOf = (spec: RuntimeSpec): RecordedRuntime => {
    const log: string[] = [];
    let installed = spec.installed ?? true;
    const probes = [...(spec.probes ?? [{ status: "running" as const }])];
    const seats = [...(spec.seats ?? [[{ alias: "altman", models: [] }]])];
    const next = <T>(queue: T[]): T => (queue.length > 1 ? (queue.shift() as T) : (queue[0] as T));
    return {
        log,
        rt: {
            isInstalled: () => installed,
            installCommand: () => "npm install -g @askalf/dario",
            install: async () => {
                log.push("install");
                const result = spec.install ?? { ok: true, path: "/g/bin/dario", output: "" };
                if (result.ok) installed = true;
                return result;
            },
            version: async () => (spec.version === undefined ? "6.30.5" : spec.version),
            upgradePlan: () => spec.upgradePlan ?? NPM_PLAN,
            upgrade: async () => {
                log.push("upgrade");
                return spec.upgrade ?? { ok: true, version: "6.30.5", output: "" };
            },
            probe: async () => {
                log.push("probe");
                return next(probes);
            },
            adminToken: () => spec.adminToken ?? null,
            prime: async (_baseUrl, token) => {
                log.push(`prime ${token}`);
                return "New chats use work first.";
            },
            startProxy: (claudeAuth) => {
                log.push(claudeAuth ? "startProxy" : "startProxy --no-claude-auth");
                return { ok: true };
            },
            login: () => {
                log.push("login");
                return { ok: true };
            },
            addChatGpt: () => {
                log.push("addChatGpt");
                return { ok: true };
            },
            hasClaudeLogin: () => spec.claudeLogin ?? true,
            hasLocalChatGpt: () => spec.localChatGpt ?? true,
            chatGptSeats: async () => {
                log.push("seats");
                return next(seats);
            },
            sleep: async () => {},
        },
    };
};

describe("ensureDarioReady", () => {
    test("an already-running proxy needs no prompt at all", async () => {
        const { surface, titles } = surfaceOf([]);
        const { rt, log } = runtimeOf({});
        const result = await ensureDarioReady(surface, rt, BASE);
        expect(result).toEqual({ ok: true, note: "dario proxy reachable." });
        expect(titles).toHaveLength(0);
        expect(log).toEqual(["probe"]);
    });

    test("declining the install aborts the switch", async () => {
        const { surface, messages } = surfaceOf(["cancel"]);
        const { rt, log } = runtimeOf({ installed: false });
        const result = await ensureDarioReady(surface, rt, BASE);
        expect(result.ok).toBe(false);
        expect(result.error).toContain("not installed");
        expect(log).toEqual([]);
        expect(messages.join("\n")).toContain("third-party");
    });

    test("the consent text names the command, the scope and the removal", async () => {
        const { surface, messages } = surfaceOf(["cancel"]);
        const { rt } = runtimeOf({ installed: false });
        await ensureDarioReady(surface, rt, BASE);
        const text = messages.join("\n");
        expect(text).toContain("npm install -g @askalf/dario");
        expect(text).toContain("global npm prefix");
        expect(text).toContain("npm uninstall -g @askalf/dario");
    });

    test("a failed install aborts the switch", async () => {
        const { surface } = surfaceOf(["install"]);
        const { rt } = runtimeOf({
            installed: false,
            install: { ok: false, output: "EACCES", error: "npm exited 1" },
        });
        const result = await ensureDarioReady(surface, rt, BASE);
        expect(result.ok).toBe(false);
        expect(result.error).toBe("npm exited 1");
    });

    test("install then start then login is three yeses", async () => {
        const { surface } = surfaceOf(["install", "start", "login"]);
        const { rt, log } = runtimeOf({
            installed: false,
            probes: [{ status: "unreachable" }, { status: "degraded" }, { status: "running" }],
        });
        const result = await ensureDarioReady(surface, rt, BASE);
        expect(result).toEqual({ ok: true, note: "dario proxy reachable." });
        expect(log).toEqual(["install", "probe", "startProxy", "probe", "login", "probe"]);
    });

    test("a start with several accounts reads them once the proxy serves", async () => {
        const { surface, messages } = surfaceOf(["start"]);
        const { rt, log } = runtimeOf({
            adminToken: "tok",
            probes: [{ status: "unreachable" }, { status: "running" }],
        });
        await ensureDarioReady(surface, rt, BASE);
        expect(log).toEqual(["probe", "startProxy", "probe", "prime tok"]);
        expect(messages).toContain("New chats use work first.");
    });

    test("declining the start still switches, with a hint", async () => {
        const { surface } = surfaceOf(["skip"]);
        const { rt, log } = runtimeOf({ probes: [{ status: "unreachable" }] });
        const result = await ensureDarioReady(surface, rt, BASE);
        expect(result.ok).toBe(true);
        expect(result.note).toContain("dario proxy");
        expect(log).not.toContain("startProxy");
    });

    test("declining the login still switches, and the note carries the reason", async () => {
        const { surface } = surfaceOf(["skip"]);
        const { rt, log } = runtimeOf({
            probes: [{ status: "degraded", detail: "none — no accounts yet" }],
        });
        const result = await ensureDarioReady(surface, rt, BASE);
        expect(result.ok).toBe(true);
        expect(result.note).toContain("no accounts yet");
        expect(result.note).toContain("dario login");
        expect(log).not.toContain("login");
    });

    test("Esc on a picker counts as declining", async () => {
        const { surface } = surfaceOf([null]);
        const { rt } = runtimeOf({ installed: false });
        const result = await ensureDarioReady(surface, rt, BASE);
        expect(result.ok).toBe(false);
    });
});

describe("dario version", () => {
    test("a current dario is not asked about", async () => {
        const { surface, titles } = surfaceOf([]);
        const { rt, log } = runtimeOf({ version: "6.30.5" });
        await ensureDarioReady(surface, rt, BASE);
        expect(titles).toHaveLength(0);
        expect(log).not.toContain("upgrade");
    });

    test("an old dario is offered the upgrade, with the command and the scope", async () => {
        const { surface, titles, messages } = surfaceOf(["upgrade"]);
        const { rt, log } = runtimeOf({ version: "6.12.3" });
        const result = await ensureDarioReady(surface, rt, BASE);
        expect(titles[0]).toContain("Upgrade dario 6.12.3");
        expect(messages.join("\n")).toContain("dario upgrade");
        expect(messages.join("\n")).toContain("6.30.5");
        expect(log).toEqual(["upgrade", "probe"]);
        expect(result).toEqual({ ok: true, note: "dario proxy reachable." });
    });

    test("declining the upgrade is advisory and says how to do it later", async () => {
        const { surface } = surfaceOf(["skip"]);
        const { rt, log } = runtimeOf({ version: "6.12.3" });
        const result = await ensureDarioReady(surface, rt, BASE);
        expect(result.ok).toBe(true);
        expect(result.note).toContain("dario upgrade");
        expect(log).not.toContain("upgrade");
    });

    test("a Homebrew install is upgraded through brew", async () => {
        const { surface, messages } = surfaceOf(["skip"]);
        const { rt } = runtimeOf({
            version: "6.12.3",
            upgradePlan: {
                kind: "brew",
                argv: ["brew", "upgrade", "dario"],
                removal: "brew uninstall dario",
            },
        });
        const result = await ensureDarioReady(surface, rt, BASE);
        expect(messages.join("\n")).toContain("brew upgrade dario");
        expect(result.note).toContain("brew upgrade dario");
    });

    test("a running proxy older than the minimum is told to restart", async () => {
        const { surface } = surfaceOf([]);
        const { rt } = runtimeOf({ probes: [{ status: "running", version: "6.12.3" }] });
        const result = await ensureDarioReady(surface, rt, BASE);
        expect(result.note).toContain("restart it");
    });
});

describe("ensureDarioReady for a ChatGPT plan", () => {
    test("a running proxy with a seat needs no prompt and never asks for a Claude login", async () => {
        const { surface, titles } = surfaceOf([]);
        const { rt, log } = runtimeOf({ probes: [{ status: "degraded", detail: "none" }] });
        const result = await ensureDarioReady(surface, rt, BASE, "chatgpt");
        expect(titles).toHaveLength(0);
        expect(log).toEqual(["probe", "seats"]);
        expect(result.note).toContain("ChatGPT seat: altman");
    });

    test("a running proxy with no seat offers dario add altman, then re-reads /codex", async () => {
        const { surface } = surfaceOf(["add"]);
        const { rt, log } = runtimeOf({ seats: [[], [{ alias: "altman", models: [] }]] });
        const result = await ensureDarioReady(surface, rt, BASE, "chatgpt");
        expect(log).toEqual(["probe", "seats", "addChatGpt", "seats"]);
        expect(result.note).toContain("altman");
    });

    test("a ChatGPT-only user gets the proxy started with --no-claude-auth", async () => {
        const { surface } = surfaceOf(["start"]);
        const { rt, log } = runtimeOf({
            claudeLogin: false,
            probes: [{ status: "unreachable" }, { status: "running" }],
        });
        await ensureDarioReady(surface, rt, BASE, "chatgpt");
        expect(log).toEqual(["probe", "startProxy --no-claude-auth", "probe", "seats"]);
    });

    test("with a Claude login too the proxy starts plain", async () => {
        const { surface } = surfaceOf(["start"]);
        const { rt, log } = runtimeOf({
            probes: [{ status: "unreachable" }, { status: "running" }],
        });
        await ensureDarioReady(surface, rt, BASE, "chatgpt");
        expect(log).toContain("startProxy");
    });

    test("no seat on disk and the proxy down: sign in before starting it", async () => {
        const { surface } = surfaceOf(["add", "start"]);
        const { rt, log } = runtimeOf({
            claudeLogin: false,
            localChatGpt: false,
            probes: [{ status: "unreachable" }, { status: "running" }],
        });
        await ensureDarioReady(surface, rt, BASE, "chatgpt");
        expect(log).toEqual([
            "probe",
            "addChatGpt",
            "startProxy --no-claude-auth",
            "probe",
            "seats",
        ]);
    });

    test("declining the sign-in with the proxy down still switches, with a hint", async () => {
        const { surface } = surfaceOf(["skip"]);
        const { rt, log } = runtimeOf({
            localChatGpt: false,
            probes: [{ status: "unreachable" }],
        });
        const result = await ensureDarioReady(surface, rt, BASE, "chatgpt");
        expect(result.ok).toBe(true);
        expect(result.note).toContain("dario add altman");
        expect(log).not.toContain("startProxy");
    });

    test("the install consent names OpenAI, not Anthropic, as the party to ask", async () => {
        const { surface, messages } = surfaceOf(["cancel"]);
        const { rt } = runtimeOf({ installed: false });
        await ensureDarioReady(surface, rt, BASE, "chatgpt");
        const text = messages.join("\n");
        expect(text).toContain("ChatGPT Subscription needs the dario proxy");
        expect(text).toContain("only OpenAI can say");
    });
});
