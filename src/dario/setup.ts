import type { OutputSink, PickerPayload } from "../commands/types.ts";
import { DARIO_BASE_URL } from "../providers/dario/index.ts";
import {
    type ChatGptSeat,
    fetchChatGptSeats,
    hasClaudeLogin,
    hasLocalChatGptAccount,
} from "./accounts.ts";
import {
    addChatGptAccount,
    DARIO_PACKAGE,
    type DarioInstallResult,
    installDario,
    isDarioInstalled,
    loginDario,
    probeDario,
    type ProbeResult,
    renderInstallCommand,
    type SpawnedProxy,
    startDarioProxy,
} from "./install.ts";
import { adminEnv, adminTokenFor, primeAccounts } from "./prime.ts";
import {
    isOlderThan,
    MIN_DARIO_VERSION,
    readDarioVersion,
    renderUpgradeCommand,
    upgradeDario,
    type UpgradePlan,
    upgradePlan,
    type UpgradeResult,
} from "./upgrade.ts";

const PROXY_WAIT_MS = 20_000;
const PROXY_POLL_MS = 500;

// Which subscription the switch is for. Both ride the same proxy and the same
// install, version and start steps; only the sign-in step differs.
export type DarioPlan = "claude" | "chatgpt";

export interface DarioSurface {
    pick(payload: PickerPayload): Promise<string | null>;
    addSystemMessage(text: string): void;
    streamOutput(): OutputSink;
    // Hands the terminal over so an OAuth flow can print and read on the real
    // tty; Ink neither paints over it nor steals its keystrokes.
    suspendTty<T>(fn: () => T): T;
}

export interface DarioRuntime {
    isInstalled(): boolean;
    installCommand(): string;
    install(onProgress: (line: string) => void): Promise<DarioInstallResult>;
    version(): Promise<string | null>;
    upgradePlan(): UpgradePlan | null;
    upgrade(plan: UpgradePlan, onProgress: (line: string) => void): Promise<UpgradeResult>;
    probe(baseUrl: string): Promise<ProbeResult>;
    adminToken(): string | null;
    startProxy(claudeAuth: boolean, adminToken: string | null): SpawnedProxy;
    prime(baseUrl: string, adminToken: string): Promise<string | null>;
    login(): { ok: boolean; error?: string };
    addChatGpt(): { ok: boolean; error?: string };
    hasClaudeLogin(): boolean;
    hasLocalChatGpt(): boolean;
    chatGptSeats(baseUrl: string): Promise<readonly ChatGptSeat[] | null>;
    sleep(ms: number): Promise<void>;
}

export const defaultRuntime: DarioRuntime = {
    isInstalled: () => isDarioInstalled(),
    installCommand: () => renderInstallCommand(),
    install: (onProgress) => installDario({ onProgress }),
    version: () => readDarioVersion(),
    upgradePlan: () => upgradePlan(),
    upgrade: (plan, onProgress) => upgradeDario(plan, { onProgress }),
    probe: (baseUrl) => probeDario(baseUrl),
    adminToken: () => adminTokenFor(),
    startProxy: (claudeAuth, token) => startDarioProxy({ claudeAuth, env: adminEnv(token) }),
    prime: (baseUrl, token) => primeAccounts(baseUrl, token),
    login: () => loginDario(),
    addChatGpt: () => addChatGptAccount(),
    hasClaudeLogin: () => hasClaudeLogin(),
    hasLocalChatGpt: () => hasLocalChatGptAccount(),
    chatGptSeats: (baseUrl) =>
        fetchChatGptSeats(baseUrl, {
            ...(process.env["DARIO_API_KEY"] ? { apiKey: process.env["DARIO_API_KEY"] } : {}),
        }),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface DarioReady {
    readonly ok: boolean;
    // Shown after a successful switch. Advisory: a proxy that is not up yet
    // fails on the first request, it does not make the switch wrong.
    readonly note?: string;
    readonly error?: string;
}

const DISCLOSURE: Readonly<Record<DarioPlan, string>> = {
    claude: [
        "dario is an independent, third-party proxy — not an Anthropic product.",
        "Using a Claude subscription from tools other than Claude Code is outside what",
        "Anthropic's own client does, and only Anthropic can say whether that risks",
        "account action.",
    ].join(" "),
    chatgpt: [
        "dario is an independent, third-party proxy — not an OpenAI product.",
        "Using a ChatGPT plan from tools other than OpenAI's own Codex clients is outside",
        "what those clients do, and only OpenAI can say whether that risks account action.",
    ].join(" "),
};

const PLAN_LABEL: Readonly<Record<DarioPlan, string>> = {
    claude: "Claude Subscription",
    chatgpt: "ChatGPT Subscription",
};

const tail = (output: string, count = 20): readonly string[] => {
    const lines = output.split("\n").filter((line) => line.length > 0);
    return lines.length <= count ? lines : lines.slice(lines.length - count);
};

const confirmInstall = async (
    surface: DarioSurface,
    rt: DarioRuntime,
    plan: DarioPlan,
): Promise<boolean> => {
    const command = rt.installCommand();
    surface.addSystemMessage(
        [
            `${PLAN_LABEL[plan]} needs the dario proxy.`,
            `  command  ${command}`,
            "  scope    your global npm prefix, not ~/.ye — the `dario` command has to be",
            "           on your PATH for it to be usable outside Ye",
            `  removal  npm uninstall -g ${DARIO_PACKAGE}`,
            "  brew     prefer Homebrew? Cancel and run `brew install askalf/tap/dario` —",
            "           Ye finds it on PATH either way",
            "",
            DISCLOSURE[plan],
        ].join("\n"),
    );
    const choice = await surface.pick({
        title: "Install dario now?",
        options: [
            { id: "install", label: "Yes, install it", description: command },
            { id: "cancel", label: "Cancel", description: "nothing is installed" },
        ],
        initialId: "cancel",
    });
    return choice === "install";
};

const runInstall = async (surface: DarioSurface, rt: DarioRuntime): Promise<DarioReady> => {
    const sink = surface.streamOutput();
    let result: DarioInstallResult;
    try {
        result = await rt.install((line) => sink.write(line));
    } finally {
        sink.close();
    }
    if (!result.ok) {
        surface.addSystemMessage(
            [`Install failed: ${result.error ?? "unknown error"}`, ...tail(result.output)].join(
                "\n",
            ),
        );
        return { ok: false, error: result.error ?? "dario install failed" };
    }
    surface.addSystemMessage(`Installed dario at ${result.path}.`);
    return { ok: true };
};

const waitForProxy = async (
    baseUrl: string,
    rt: DarioRuntime,
    budgetMs = PROXY_WAIT_MS,
): Promise<ProbeResult> => {
    let waited = 0;
    let last: ProbeResult = { status: "unreachable" };
    while (waited < budgetMs) {
        last = await rt.probe(baseUrl);
        if (last.status !== "unreachable") return last;
        await rt.sleep(PROXY_POLL_MS);
        waited += PROXY_POLL_MS;
    }
    return last;
};

const offerStart = async (
    baseUrl: string,
    surface: DarioSurface,
    rt: DarioRuntime,
    claudeAuth: boolean,
): Promise<ProbeResult> => {
    const command = claudeAuth ? "dario proxy" : "dario proxy --no-claude-auth";
    const choice = await surface.pick({
        title: "The dario proxy is not running. Start it now?",
        options: [
            {
                id: "start",
                label: "Yes, start it in the background",
                description: claudeAuth
                    ? `\`${command}\` — keeps running after Ye exits`
                    : `\`${command}\` — ChatGPT only, no Claude login here; keeps running after Ye exits`,
            },
            { id: "skip", label: "Not now", description: "start it yourself later" },
        ],
        initialId: "start",
    });
    if (choice !== "start") return { status: "unreachable" };

    const token = claudeAuth ? rt.adminToken() : null;
    const spawned = rt.startProxy(claudeAuth, token);
    if (!spawned.ok) {
        surface.addSystemMessage(`Could not start the dario proxy: ${spawned.error}`);
        return { status: "unreachable" };
    }
    surface.addSystemMessage("Starting the dario proxy…");
    const probe = await waitForProxy(baseUrl, rt);
    if (token !== null && probe.status === "running") {
        const primed = await rt.prime(baseUrl, token);
        if (primed !== null) surface.addSystemMessage(primed);
    }
    return probe;
};

const offerLogin = async (
    baseUrl: string,
    surface: DarioSurface,
    rt: DarioRuntime,
    detail: string | undefined,
): Promise<ProbeResult> => {
    const choice = await surface.pick({
        title: detail
            ? `The dario proxy is up but cannot serve (${detail}). Log in now?`
            : "The dario proxy is up but has no usable Claude account. Log in now?",
        options: [
            {
                id: "login",
                label: "Yes, log in",
                description: "`dario login` — hands the terminal over, then returns here",
            },
            { id: "skip", label: "Not now", description: "run `dario login` yourself later" },
        ],
        initialId: "login",
    });
    if (choice !== "login") return { status: "degraded", ...(detail ? { detail } : {}) };

    const result = surface.suspendTty(() => rt.login());
    if (!result.ok) {
        surface.addSystemMessage(`dario login failed: ${result.error}`);
        return { status: "degraded", ...(detail ? { detail } : {}) };
    }
    // The proxy picks up new accounts without a restart, but not instantly.
    return waitForProxy(baseUrl, rt, 5_000);
};

const offerUpgrade = async (
    current: string,
    surface: DarioSurface,
    rt: DarioRuntime,
): Promise<string | undefined> => {
    const plan = rt.upgradePlan();
    if (plan === null) return undefined;
    const command = renderUpgradeCommand(plan);
    surface.addSystemMessage(
        [
            `dario ${current} is older than ${MIN_DARIO_VERSION}, the oldest release Ye is tested`,
            "against. An older dario may not know the newest Claude and GPT models, which then",
            "answer 400 or are missing; the models it already knew keep working.",
            `  command  ${command}`,
            `  scope    ${plan.kind === "brew" ? "the Homebrew formula dario came from" : `the global ${plan.kind} prefix dario came from`}`,
            `  removal  ${plan.removal}`,
        ].join("\n"),
    );
    const choice = await surface.pick({
        title: `Upgrade dario ${current} now?`,
        options: [
            { id: "upgrade", label: "Yes, upgrade it", description: command },
            { id: "skip", label: "Not now", description: `keep ${current}` },
        ],
        initialId: "upgrade",
    });
    if (choice !== "upgrade") {
        return `dario ${current} is older than ${MIN_DARIO_VERSION}; newer models may answer 400. Run \`${command}\`.`;
    }
    const sink = surface.streamOutput();
    let result: UpgradeResult;
    try {
        result = await rt.upgrade(plan, (line) => sink.write(line));
    } finally {
        sink.close();
    }
    if (!result.ok) {
        surface.addSystemMessage(
            [`Upgrade failed: ${result.error ?? "unknown error"}`, ...tail(result.output)].join(
                "\n",
            ),
        );
        return `dario is still ${current}; run \`${command}\` yourself.`;
    }
    surface.addSystemMessage(`Upgraded dario to ${result.version ?? "the latest release"}.`);
    return undefined;
};

const offerAddChatGpt = async (surface: DarioSurface, rt: DarioRuntime): Promise<boolean> => {
    const choice = await surface.pick({
        title: "dario has no ChatGPT account yet. Sign one in now?",
        options: [
            {
                id: "add",
                label: "Yes, sign in",
                description:
                    "`dario add altman` — prints a URL; paste the localhost address you land on back",
            },
            { id: "skip", label: "Not now", description: "run `dario add altman` yourself later" },
        ],
        initialId: "add",
    });
    if (choice !== "add") return false;
    const result = surface.suspendTty(() => rt.addChatGpt());
    if (!result.ok) {
        surface.addSystemMessage(`dario add altman failed: ${result.error}`);
        return false;
    }
    return true;
};

const readyNote = (probe: ProbeResult): string => {
    if (probe.status === "running") return "dario proxy reachable.";
    if (probe.status === "degraded") {
        return probe.detail
            ? `dario proxy is running but cannot serve (${probe.detail}). Run \`dario login\`.`
            : "dario proxy is running but has no usable account. Run `dario login`.";
    }
    return "dario proxy is not running. Start it with `dario proxy`.";
};

const claudeSteps = async (
    baseUrl: string,
    surface: DarioSurface,
    rt: DarioRuntime,
): Promise<ProbeResult> => {
    let probe = await rt.probe(baseUrl);
    if (probe.status === "unreachable") probe = await offerStart(baseUrl, surface, rt, true);
    if (probe.status === "degraded") probe = await offerLogin(baseUrl, surface, rt, probe.detail);
    return probe;
};

// The ChatGPT side never needs a Claude login, and /health cannot say whether
// it will serve: without --no-claude-auth a ChatGPT-only proxy reports 503 with
// oauth `none` while serving /v1/responses fine, and with it /health is 200
// whatever the seat's state. So reachability comes from /health and readiness
// from GET /codex. A proxy started with no Claude login and no ChatGPT seat
// exits at once, which is why the sign-in comes before the start when the
// proxy is down.
const chatGptSteps = async (
    baseUrl: string,
    surface: DarioSurface,
    rt: DarioRuntime,
): Promise<string> => {
    let probe = await rt.probe(baseUrl);
    if (probe.status === "unreachable") {
        const claudeAuth = rt.hasClaudeLogin();
        if (!rt.hasLocalChatGpt() && !(await offerAddChatGpt(surface, rt))) {
            return "dario has no ChatGPT account. Run `dario add altman`, then `dario proxy`.";
        }
        probe = await offerStart(baseUrl, surface, rt, claudeAuth);
        if (probe.status === "unreachable") return readyNote(probe);
        return chatGptSeatNote(await rt.chatGptSeats(baseUrl));
    }
    let seats = await rt.chatGptSeats(baseUrl);
    if (seats !== null && seats.length === 0 && (await offerAddChatGpt(surface, rt))) {
        // A running proxy serves a new seat on its next request, no restart.
        seats = await rt.chatGptSeats(baseUrl);
    }
    return chatGptSeatNote(seats);
};

const chatGptSeatNote = (seats: readonly ChatGptSeat[] | null): string => {
    if (seats === null) {
        return "dario proxy reachable, but GET /codex did not answer — check `dario codex list`.";
    }
    if (seats.length === 0) {
        return "dario proxy reachable but has no ChatGPT account. Run `dario add altman`.";
    }
    const names = seats.map((s) => s.alias).join(", ");
    return `dario proxy reachable · ChatGPT ${seats.length === 1 ? "seat" : "seats"}: ${names}.`;
};

// Consent is explicit at every step: nothing is installed, upgraded, started or
// authenticated without a yes. Only a declined install aborts the switch —
// everything past that is advisory, matching how Ollama treats a dead daemon.
export const ensureDarioReady = async (
    surface: DarioSurface,
    rt: DarioRuntime = defaultRuntime,
    baseUrl: string = DARIO_BASE_URL,
    plan: DarioPlan = "claude",
): Promise<DarioReady> => {
    if (!rt.isInstalled()) {
        if (!(await confirmInstall(surface, rt, plan))) {
            return { ok: false, error: "dario is not installed; switch cancelled" };
        }
        const installed = await runInstall(surface, rt);
        if (!installed.ok) return installed;
    }

    const notes: string[] = [];
    const version = await rt.version();
    if (version !== null && isOlderThan(version, MIN_DARIO_VERSION)) {
        const note = await offerUpgrade(version, surface, rt);
        if (note !== undefined) notes.push(note);
    }

    if (plan === "chatgpt") {
        notes.push(await chatGptSteps(baseUrl, surface, rt));
        return { ok: true, note: notes.join("\n") };
    }

    const probe = await claudeSteps(baseUrl, surface, rt);
    notes.push(readyNote(probe));
    // dario binds its version at import, so a proxy started before the upgrade
    // keeps serving the old template until it is restarted.
    if (probe.version !== undefined && isOlderThan(probe.version, MIN_DARIO_VERSION)) {
        notes.push(
            `The running proxy is still dario ${probe.version}; restart it to serve the newer models.`,
        );
    }
    return { ok: true, note: notes.join("\n") };
};
