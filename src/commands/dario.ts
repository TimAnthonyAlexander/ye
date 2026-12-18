import type { Config } from "../config/index.ts";
import type { ChatGptSeat } from "../dario/accounts.ts";
import {
    DARIO_BINARY,
    defaultWhich,
    probeDario,
    runForeground,
    type ProbeResult,
} from "../dario/install.ts";
import {
    fetchChatGptAccounts,
    fetchClaudeAccounts,
    localAccounts,
    testClaude,
    type ClaudeAccount,
    type TestResult,
} from "../dario/pool.ts";
import { restartDarioProxy, type RestartResult } from "../dario/restart.ts";
import { isOlderThan, MIN_DARIO_VERSION, readDarioVersion } from "../dario/upgrade.ts";
import { resetPlanUsageCache } from "../dario/usage.ts";
import { resolveApiKey } from "../providers/apiKey.ts";
import { DARIO_BASE_URL } from "../providers/dario/index.ts";
import type { SlashCommand, SlashCommandContext, SlashCommandResult } from "./types.ts";

type Plan = "claude" | "chatgpt";

const PLAN_LABEL: Record<Plan, string> = { claude: "Claude", chatgpt: "ChatGPT" };

const USAGE =
    "/dario · /dario add [claude|chatgpt] [name] · /dario remove [name] · /dario reauth [name] · /dario restart";

export interface DarioCommandDeps {
    installed(): boolean;
    probe(baseUrl: string): Promise<ProbeResult>;
    installedVersion(): Promise<string | null>;
    claudeAccounts(baseUrl: string, apiKey?: string): Promise<readonly ClaudeAccount[] | null>;
    chatgptAccounts(baseUrl: string, apiKey?: string): Promise<readonly ChatGptSeat[] | null>;
    local(): { readonly claude: readonly string[]; readonly chatgpt: readonly string[] };
    test(baseUrl: string, apiKey?: string): Promise<TestResult>;
    // A dario command that needs the terminal: a sign-in.
    interactive(args: readonly string[]): { ok: boolean; error?: string };
    // A dario command that only prints: what it said.
    quiet(args: readonly string[]): { ok: boolean; output: string };
    restart(baseUrl: string): Promise<RestartResult>;
}

const quietDario = (args: readonly string[]): { ok: boolean; output: string } => {
    const path = defaultWhich(DARIO_BINARY);
    if (path === null) return { ok: false, output: "dario is not installed." };
    try {
        const out = Bun.spawnSync({
            cmd: [path, ...args],
            stdio: ["ignore", "pipe", "pipe"],
        });
        const output = `${out.stdout.toString()}\n${out.stderr.toString()}`
            .replace(/\[dario\]\s*/g, "")
            .trim();
        return { ok: out.exitCode === 0, output };
    } catch (e) {
        return { ok: false, output: e instanceof Error ? e.message : String(e) };
    }
};

export const defaultDarioDeps: DarioCommandDeps = {
    installed: () => defaultWhich(DARIO_BINARY) !== null,
    probe: (baseUrl) => probeDario(baseUrl),
    installedVersion: () => readDarioVersion(),
    claudeAccounts: (baseUrl, apiKey) => fetchClaudeAccounts(baseUrl, apiKey ? { apiKey } : {}),
    chatgptAccounts: (baseUrl, apiKey) => fetchChatGptAccounts(baseUrl, apiKey ? { apiKey } : {}),
    local: () => localAccounts(),
    test: (baseUrl, apiKey) => testClaude(baseUrl, apiKey ? { apiKey } : {}),
    interactive: (args) => runForeground(args, `dario ${args.join(" ")}`),
    quiet: quietDario,
    restart: (baseUrl) => restartDarioProxy(baseUrl),
};

const target = (config: Config): { readonly baseUrl: string; readonly apiKey?: string } => {
    const block = config.providers["dario"];
    const apiKey = block ? resolveApiKey(block) : undefined;
    return { baseUrl: block?.baseUrl ?? DARIO_BASE_URL, ...(apiKey ? { apiKey } : {}) };
};

const pct = (ratio: number | null): string =>
    ratio === null ? "–" : `${Math.round(ratio * 100)}%`;

// What needs doing about an account, in words, with the command that does it.
const claudeProblem = (a: ClaudeAccount): string | null => {
    if (a.action === "regrant" || a.status === "auth-cooldown") {
        return `sign-in failing · /dario reauth ${a.alias}`;
    }
    if (a.daysToSignIn !== null && a.daysToSignIn <= 3) {
        return `sign-in runs out in ${a.daysToSignIn}d · /dario reauth ${a.alias}`;
    }
    if (a.status === "rejected") return "at its limit for now";
    return null;
};

// `onDisk`: the accounts dario has files for. The running proxy keeps serving
// one whose file is gone until it restarts, since it reads them only at start.
export const claudeLines = (
    accounts: readonly ClaudeAccount[],
    onDisk: readonly string[],
): string[] => {
    const width = Math.max(...accounts.map((a) => a.alias.length));
    const emailWidth = Math.max(...accounts.map((a) => (a.email ?? "").length));
    return accounts.map((a) => {
        const problem = onDisk.includes(a.alias)
            ? claudeProblem(a)
            : "removed, still used until dario restarts · /dario restart";
        const parts = [
            `5h ${pct(a.used5h)}`,
            `7d ${pct(a.used7d)}`,
            `${a.served} requests`,
            ...(a.limited > 0 ? [`${a.limited} rate-limited`] : []),
            problem ?? (a.daysToSignIn !== null ? `sign in again in ${a.daysToSignIn}d` : "ok"),
        ];
        return `  ${a.alias.padEnd(width)}  ${(a.email ?? "").padEnd(emailWidth)}  ${parts.join(" · ")}`;
    });
};

export const chatgptLines = (accounts: readonly ChatGptSeat[]): string[] => {
    const width = Math.max(...accounts.map((a) => a.alias.length));
    return accounts.map((a) => {
        const state = a.lastRefreshError
            ? `sign-in failing (${a.lastRefreshError}) · /dario reauth ${a.alias}`
            : (a.status ?? "ok");
        const n = a.models.length;
        const models = n > 0 ? ` · ${n} model${n === 1 ? "" : "s"}` : "";
        return `  ${a.alias.padEnd(width)}  ${state}${models}`;
    });
};

const describeTest = (result: TestResult): string =>
    result.ok
        ? `test request answered in ${(result.ms / 1000).toFixed(1)}s`
        : `test request failed: ${result.message}`;

// dario binds its version when it starts, so an upgrade on disk changes nothing
// until the proxy is restarted.
export const versionNotes = (running: string | undefined, installed: string | null): string[] => {
    if (running === undefined) return [];
    const notes: string[] = [];
    if (installed !== null && isOlderThan(running, installed)) {
        notes.push(
            `  ${installed} is installed, but the running proxy is still ${running}. /dario restart switches to it.`,
        );
    }
    if (isOlderThan(running, MIN_DARIO_VERSION)) {
        notes.push(
            `  Ye needs dario ${MIN_DARIO_VERSION} or newer: older ones show no plan usage under the status bar and miss the newest models.${installed === null || isOlderThan(installed, MIN_DARIO_VERSION) ? " Run `dario upgrade`, then /dario restart." : ""}`,
        );
    }
    return notes;
};

const NOT_INSTALLED = [
    "dario is not set up on this machine. It is the small local program that lets Ye use a Claude or ChatGPT subscription.",
    "/provider dario sets it up for a Claude plan, /provider dario-openai for a ChatGPT plan.",
].join("\n");

const showStatus = async (
    ctx: SlashCommandContext,
    deps: DarioCommandDeps,
): Promise<SlashCommandResult> => {
    if (!deps.installed()) {
        ctx.addSystemMessage(NOT_INSTALLED);
        return { kind: "ok" };
    }
    const { baseUrl, apiKey } = target(ctx.config);
    const probe = await deps.probe(baseUrl);
    const lines: string[] = [];
    if (probe.status === "unreachable") {
        const local = deps.local();
        lines.push(`dario is not running at ${baseUrl}. /dario restart starts it.`);
        lines.push(
            `  Claude accounts:  ${local.claude.length > 0 ? local.claude.join(", ") : "none"}`,
            `  ChatGPT accounts: ${local.chatgpt.length > 0 ? local.chatgpt.join(", ") : "none"}`,
        );
        lines.push(USAGE);
        ctx.addSystemMessage(lines.join("\n"));
        return { kind: "ok" };
    }

    const [claude, chatgpt] = await Promise.all([
        deps.claudeAccounts(baseUrl, apiKey),
        deps.chatgptAccounts(baseUrl, apiKey),
    ]);
    const version = probe.version !== undefined ? ` ${probe.version}` : "";
    lines.push(
        `dario${version} is running at ${baseUrl}${probe.status === "degraded" && probe.detail ? ` (${probe.detail})` : ""}.`,
    );
    lines.push(...versionNotes(probe.version, await deps.installedVersion()));

    if (claude === null) {
        lines.push("Claude accounts: dario did not say (an older dario, or keyed against Ye).");
    } else if (claude.length === 0) {
        lines.push("Claude accounts: none · /dario add claude");
    } else {
        const test = await deps.test(baseUrl, apiKey);
        lines.push(
            `Claude accounts · ${describeTest(test)}`,
            ...claudeLines(claude, deps.local().claude),
        );
    }

    if (chatgpt === null) {
        lines.push("ChatGPT accounts: dario did not say.");
    } else if (chatgpt.length === 0) {
        lines.push("ChatGPT accounts: none · /dario add chatgpt");
    } else {
        lines.push("ChatGPT accounts", ...chatgptLines(chatgpt));
    }
    lines.push(USAGE);
    ctx.addSystemMessage(lines.join("\n"));
    return { kind: "ok" };
};

// A name for the account, as dario stores it: letters, digits, - and _.
export const validName = (name: string): boolean => /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(name);

const askPlan = async (ctx: SlashCommandContext, title: string): Promise<Plan | null> => {
    const id = await ctx.pick({
        title,
        options: [
            { id: "claude", label: "Claude", description: "a Claude Pro or Max plan" },
            { id: "chatgpt", label: "ChatGPT", description: "a ChatGPT Plus or Pro plan" },
        ],
    });
    return id === "claude" || id === "chatgpt" ? id : null;
};

const askName = async (
    ctx: SlashCommandContext,
    plan: Plan,
    taken: readonly string[],
): Promise<string | null> => {
    for (;;) {
        const typed = await ctx.askText(
            `Name for this ${PLAN_LABEL[plan]} account`,
            "A short name you will recognise, like work or personal. Letters, digits, - and _.",
        );
        if (typed === null) return null;
        const name = typed.trim();
        if (!validName(name)) {
            ctx.addSystemMessage(`"${name}" cannot be a name: use letters, digits, - and _.`);
            continue;
        }
        if (taken.includes(name)) {
            ctx.addSystemMessage(`There is already an account named "${name}". Pick another.`);
            continue;
        }
        return name;
    }
};

interface Known {
    readonly alias: string;
    readonly plan: Plan;
    readonly detail: string;
}

// Every account dario has, from the running proxy, or from disk when it is down.
const knownAccounts = async (
    ctx: SlashCommandContext,
    deps: DarioCommandDeps,
): Promise<Known[]> => {
    const { baseUrl, apiKey } = target(ctx.config);
    const [claude, chatgpt] = await Promise.all([
        deps.claudeAccounts(baseUrl, apiKey),
        deps.chatgptAccounts(baseUrl, apiKey),
    ]);
    const local = deps.local();
    return [
        ...(claude?.map((a) => ({
            alias: a.alias,
            plan: "claude" as const,
            detail: a.email ?? "",
        })) ?? local.claude.map((alias) => ({ alias, plan: "claude" as const, detail: "" }))),
        ...(chatgpt?.map((a) => ({ alias: a.alias, plan: "chatgpt" as const, detail: "" })) ??
            local.chatgpt.map((alias) => ({ alias, plan: "chatgpt" as const, detail: "" }))),
    ];
};

const pickAccount = async (
    ctx: SlashCommandContext,
    accounts: readonly Known[],
    title: string,
): Promise<Known | null> => {
    const id = await ctx.pick({
        title,
        options: accounts.map((a) => ({
            id: `${a.plan}:${a.alias}`,
            label: a.alias,
            description: [PLAN_LABEL[a.plan], a.detail].filter((s) => s.length > 0).join(" · "),
        })),
    });
    return accounts.find((a) => `${a.plan}:${a.alias}` === id) ?? null;
};

const findAccount = async (
    ctx: SlashCommandContext,
    deps: DarioCommandDeps,
    name: string,
    verb: string,
): Promise<Known | null | SlashCommandResult> => {
    const accounts = await knownAccounts(ctx, deps);
    if (accounts.length === 0) {
        ctx.addSystemMessage("dario has no accounts yet. /dario add adds one.");
        return null;
    }
    if (name.length === 0) return await pickAccount(ctx, accounts, `Which account to ${verb}?`);
    const matches = accounts.filter((a) => a.alias === name);
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) return await pickAccount(ctx, matches, `Which "${name}"?`);
    return {
        kind: "error",
        message: `No account named "${name}". Accounts: ${accounts.map((a) => a.alias).join(", ")}.`,
    };
};

// dario reads Claude accounts once, when it starts; ChatGPT ones on every request.
const afterChange = async (
    ctx: SlashCommandContext,
    deps: DarioCommandDeps,
    plan: Plan,
): Promise<SlashCommandResult> => {
    if (plan === "claude") {
        const { baseUrl } = target(ctx.config);
        ctx.addSystemMessage("Restarting dario so it uses the change…");
        const restarted = await deps.restart(baseUrl);
        if (!restarted.ok) return { kind: "error", message: restarted.error };
        ctx.addSystemMessage(restarted.note);
    }
    resetPlanUsageCache();
    return await showStatus(ctx, deps);
};

const add = async (
    ctx: SlashCommandContext,
    deps: DarioCommandDeps,
    words: readonly string[],
): Promise<SlashCommandResult> => {
    const first = (words[0] ?? "").toLowerCase();
    let plan: Plan | null = first === "claude" || first === "chatgpt" ? first : null;
    let name = plan !== null ? (words[1] ?? "") : (words[0] ?? "");
    plan ??= await askPlan(ctx, "Add which kind of account?");
    if (plan === null) return { kind: "ok" };
    const taken = (await knownAccounts(ctx, deps))
        .filter((a) => a.plan === plan)
        .map((a) => a.alias);
    if (name.length === 0) {
        const asked = await askName(ctx, plan, taken);
        if (asked === null) return { kind: "ok" };
        name = asked;
    } else if (!validName(name)) {
        return {
            kind: "error",
            message: `"${name}" cannot be a name: use letters, digits, - and _.`,
        };
    } else if (taken.includes(name)) {
        return {
            kind: "error",
            message: `There is already an account named "${name}". /dario reauth ${name} signs it in again.`,
        };
    }
    const args = plan === "claude" ? ["accounts", "add", name] : ["codex", "add", name];
    ctx.addSystemMessage(
        plan === "claude"
            ? `Signing in a Claude account as "${name}". Your browser opens; if it does not, open the link dario prints.`
            : `Signing in a ChatGPT account as "${name}". Open the link dario prints, sign in, then paste the page address you land on.`,
    );
    const signedIn = ctx.suspendTty(() => deps.interactive(args));
    if (!signedIn.ok) {
        return {
            kind: "error",
            message: `Sign-in did not finish: ${signedIn.error ?? "cancelled"}.`,
        };
    }
    ctx.addSystemMessage(`Added ${PLAN_LABEL[plan]} account "${name}".`);
    return await afterChange(ctx, deps, plan);
};

const remove = async (
    ctx: SlashCommandContext,
    deps: DarioCommandDeps,
    name: string,
): Promise<SlashCommandResult> => {
    const found = await findAccount(ctx, deps, name, "remove");
    if (found === null) return { kind: "ok" };
    if ("kind" in found) return found;
    // Already gone from disk, still held by the running proxy: only a restart is left.
    if (found.plan === "claude" && !deps.local().claude.includes(found.alias)) {
        ctx.addSystemMessage(
            `"${found.alias}" is already removed; dario keeps using it until it restarts.`,
        );
        return await afterChange(ctx, deps, "claude");
    }
    const choice = await ctx.pick({
        title: `Remove ${PLAN_LABEL[found.plan]} account "${found.alias}"? Its sign-in is deleted; adding it back means signing in again.`,
        options: [
            { id: "cancel", label: "Keep it" },
            { id: "remove", label: `Remove ${found.alias}` },
        ],
        initialId: "cancel",
    });
    if (choice !== "remove") return { kind: "ok" };
    const args =
        found.plan === "claude"
            ? ["accounts", "remove", found.alias]
            : ["codex", "remove", found.alias];
    const result = deps.quiet(args);
    if (!result.ok)
        return { kind: "error", message: result.output || "dario could not remove it." };
    ctx.addSystemMessage(`Removed ${PLAN_LABEL[found.plan]} account "${found.alias}".`);
    return await afterChange(ctx, deps, found.plan);
};

const reauth = async (
    ctx: SlashCommandContext,
    deps: DarioCommandDeps,
    name: string,
): Promise<SlashCommandResult> => {
    const found = await findAccount(ctx, deps, name, "sign in again");
    if (found === null) return { kind: "ok" };
    if ("kind" in found) return found;
    const args =
        found.plan === "claude"
            ? ["accounts", "add", found.alias, "--force-reauth"]
            : ["codex", "add", found.alias, "--force-reauth"];
    ctx.addSystemMessage(
        `Signing "${found.alias}" in again. Use the same ${PLAN_LABEL[found.plan]} account; dario refuses a different one.`,
    );
    const signedIn = ctx.suspendTty(() => deps.interactive(args));
    if (!signedIn.ok) {
        return {
            kind: "error",
            message: `Sign-in did not finish: ${signedIn.error ?? "cancelled"}.`,
        };
    }
    ctx.addSystemMessage(`Signed "${found.alias}" in again.`);
    return await afterChange(ctx, deps, found.plan);
};

export const buildDarioCommand = (deps: DarioCommandDeps): SlashCommand => ({
    name: "dario",
    description:
        "Your Claude and ChatGPT subscription accounts: list, test, add, remove, sign in again.",
    usage: "/dario [add|remove|reauth|restart]",
    execute: async (args: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
        const words = args
            .trim()
            .split(/\s+/)
            .filter((w) => w.length > 0);
        const verb = (words[0] ?? "").toLowerCase();
        const rest = words.slice(1);
        if (verb === "" || verb === "status" || verb === "test" || verb === "list") {
            return await showStatus(ctx, deps);
        }
        if (!deps.installed()) {
            ctx.addSystemMessage(NOT_INSTALLED);
            return { kind: "ok" };
        }
        switch (verb) {
            case "add":
                return await add(ctx, deps, rest);
            case "remove":
            case "rm":
                return await remove(ctx, deps, rest[0] ?? "");
            case "reauth":
            case "login":
                return await reauth(ctx, deps, rest[0] ?? "");
            case "restart":
            case "start": {
                const result = await deps.restart(target(ctx.config).baseUrl);
                if (!result.ok) return { kind: "error", message: result.error };
                ctx.addSystemMessage(result.note);
                resetPlanUsageCache();
                return { kind: "ok" };
            }
            default:
                return { kind: "error", message: `Unknown subcommand \`${verb}\`. ${USAGE}` };
        }
    },
});

export const DarioCommand = buildDarioCommand(defaultDarioDeps);
