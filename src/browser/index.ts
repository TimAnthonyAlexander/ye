import { arch } from "node:os";
import type { Subprocess } from "bun";
import { BROWSER_PROFILES_DIR } from "../storage/paths.ts";
import { killGroup, killGroupHard } from "../tools/bash/kill.ts";
import { CdpClient, CdpError, type CdpParams } from "./cdp.ts";
import type { BrowserKind } from "./discover.ts";
import { launchBrowser, removeProfile, type LaunchedBrowser } from "./launch.ts";
import { presentedIdentity, type PresentedIdentity } from "./userAgent.ts";

export {
    resolveBrowser,
    systemDiscoveryDeps,
    type BrowserKind,
    type BrowserResolution,
} from "./discover.ts";

const LAUNCH_TIMEOUT_MS = 15_000;
const CONNECT_TIMEOUT_MS = 5_000;
const LOAD_TIMEOUT_MS = 15_000;
const CLOSE_TAB_TIMEOUT_MS = 2_000;
const IDLE_SHUTDOWN_MS = 5 * 60 * 1000;
// A browser that failed to start is not retried on every search: each attempt
// can cost the whole launch timeout, and the fetch path is still there.
const FAILURE_BACKOFF_MS = 10 * 60 * 1000;

export interface BrowserTarget {
    readonly path: string;
    readonly kind: BrowserKind;
}

export interface RenderOptions {
    readonly signal: AbortSignal;
    readonly maxBytes: number;
    readonly loadTimeoutMs?: number;
}

export type RenderResult =
    | { readonly ok: true; readonly status: number | null; readonly html: string }
    | { readonly ok: false; readonly error: string };

export type RenderPage = (
    target: BrowserTarget,
    url: string,
    opts: RenderOptions,
) => Promise<RenderResult>;

interface Live {
    readonly binary: string;
    readonly launched: LaunchedBrowser;
    readonly client: CdpClient;
    readonly identity: PresentedIdentity;
}

let live: Live | null = null;
let starting: Promise<Live> | null = null;
let generation = 0;
let active = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let lastFailure: { readonly binary: string; readonly at: number; readonly message: string } | null =
    null;
interface Reapable {
    readonly proc: Subprocess;
    readonly profileDir: string;
}

// Every browser process not yet confirmed dead: retired ones still exiting and
// ones mid-launch that the exit hook would otherwise never learn about.
const dying = new Set<Reapable>();
let exitHookInstalled = false;

const message = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

// Chrome is a child of this process; a Ye that exits without killing its
// process group leaves a headless browser and its helpers running forever.
const installExitHook = (): void => {
    if (exitHookInstalled) return;
    exitHookInstalled = true;
    process.once("exit", () => {
        const doomed = [...dying, ...(live !== null ? [live.launched] : [])];
        for (const entry of doomed) {
            killGroup(entry.proc, "SIGKILL");
            removeProfile(entry.profileDir);
        }
    });
};

const retire = (target: Live): void => {
    if (live === target) live = null;
    target.client.close();
    const entry = { proc: target.launched.proc, profileDir: target.launched.profileDir };
    dying.add(entry);
    killGroupHard(entry.proc);
    void entry.proc.exited.then(() => {
        dying.delete(entry);
        removeProfile(entry.profileDir);
    });
};

const start = async (target: BrowserTarget, gen: number): Promise<Live> => {
    let spawnedEntry: Reapable | null = null;
    installExitHook();
    const launched = await launchBrowser(target.path, {
        profileRoot: BROWSER_PROFILES_DIR,
        timeoutMs: LAUNCH_TIMEOUT_MS,
        onSpawn: (proc, profileDir) => {
            const entry = { proc, profileDir };
            dying.add(entry);
            void proc.exited.then(() => dying.delete(entry));
            spawnedEntry = entry;
        },
    });
    let client: CdpClient;
    try {
        client = await CdpClient.connect(launched.wsUrl, CONNECT_TIMEOUT_MS);
    } catch (error) {
        killGroup(launched.proc, "SIGKILL");
        removeProfile(launched.profileDir);
        throw error;
    }
    const entry: Live = {
        binary: target.path,
        launched,
        client,
        identity: presentedIdentity("", "", target.kind, process.platform, arch()),
    };
    try {
        const version = await client.send("Browser.getVersion");
        const resolved: Live = {
            ...entry,
            identity: presentedIdentity(
                String(version.userAgent ?? ""),
                String(version.product ?? ""),
                target.kind,
                process.platform,
                arch(),
            ),
        };
        if (gen !== generation) throw new Error("browser shut down while starting");
        client.onClose(() => {
            if (live === resolved) retire(resolved);
        });
        void launched.proc.exited.then(() => {
            if (live === resolved) retire(resolved);
        });
        if (spawnedEntry !== null) dying.delete(spawnedEntry);
        return resolved;
    } catch (error) {
        retire(entry);
        throw error;
    }
};

const ensure = async (target: BrowserTarget): Promise<Live> => {
    if (live !== null && live.binary === target.path && !live.client.closed) return live;
    if (live !== null) retire(live);
    if (
        lastFailure !== null &&
        lastFailure.binary === target.path &&
        Date.now() - lastFailure.at < FAILURE_BACKOFF_MS
    ) {
        throw new Error(`browser failed to start earlier (${lastFailure.message})`);
    }
    if (starting === null) {
        const gen = generation;
        starting = start(target, gen)
            .then((started) => {
                live = started;
                lastFailure = null;
                return started;
            })
            .catch((error: unknown) => {
                if (gen === generation) {
                    lastFailure = { binary: target.path, at: Date.now(), message: message(error) };
                }
                throw error;
            })
            .finally(() => {
                starting = null;
            });
    }
    return starting;
};

const raceAbort = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> =>
    new Promise<T>((resolve, reject) => {
        if (signal.aborted) {
            reject(new CdpError("aborted", "aborted"));
            return;
        }
        const onAbort = (): void => reject(new CdpError("aborted", "aborted"));
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then(
            (value) => {
                signal.removeEventListener("abort", onAbort);
                resolve(value);
            },
            (error: unknown) => {
                signal.removeEventListener("abort", onAbort);
                reject(error);
            },
        );
    });

const armIdle = (): void => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
    if (active > 0 || live === null) return;
    idleTimer = setTimeout(() => {
        idleTimer = null;
        if (active === 0) shutdownBrowser();
    }, IDLE_SHUTDOWN_MS);
    idleTimer.unref?.();
};

const SNAPSHOT_EXPRESSION =
    "JSON.stringify({" +
    'status: performance.getEntriesByType("navigation")[0]?.responseStatus ?? null,' +
    "html: document.documentElement.outerHTML})";

const snapshot = (result: CdpParams): { status: number | null; html: string } | null => {
    const remote = result.result as { value?: unknown } | undefined;
    if (typeof remote?.value !== "string") return null;
    const parsed = JSON.parse(remote.value) as { status?: unknown; html?: unknown };
    if (typeof parsed.html !== "string") return null;
    const status = typeof parsed.status === "number" && parsed.status > 0 ? parsed.status : null;
    return { status, html: parsed.html };
};

const renderIn = async (b: Live, url: string, opts: RenderOptions): Promise<RenderResult> => {
    const { client, identity } = b;
    const created = await client.send("Target.createTarget", { url: "about:blank" });
    const targetId = String(created.targetId);
    try {
        const attached = await client.send("Target.attachToTarget", { targetId, flatten: true });
        const sessionId = String(attached.sessionId);
        const call = { sessionId, signal: opts.signal };
        await client.send(
            "Emulation.setUserAgentOverride",
            {
                userAgent: identity.userAgent,
                acceptLanguage: identity.acceptLanguage,
                platform: identity.platform,
                userAgentMetadata: identity.userAgentMetadata,
            },
            call,
        );
        await client.send("Page.enable", {}, call);
        const loadTimeoutMs = opts.loadTimeoutMs ?? LOAD_TIMEOUT_MS;
        const loaded = client.waitFor("Page.loadEventFired", {
            sessionId,
            timeoutMs: loadTimeoutMs,
            signal: opts.signal,
        });
        loaded.catch(() => undefined);
        const nav = await client.send(
            "Page.navigate",
            { url },
            { ...call, timeoutMs: loadTimeoutMs },
        );
        if (typeof nav.errorText === "string" && nav.errorText.length > 0) {
            return { ok: false, error: `navigation failed: ${nav.errorText}` };
        }
        // A load that never fires is read anyway: search results are in the
        // server-rendered document long before every subresource settles.
        await loaded.catch(() => {
            if (opts.signal.aborted) throw new CdpError("aborted", "aborted");
        });
        const evaluated = await client.send(
            "Runtime.evaluate",
            { expression: SNAPSHOT_EXPRESSION, returnByValue: true },
            call,
        );
        const page = snapshot(evaluated);
        if (page === null) return { ok: false, error: "could not read the page" };
        if (Buffer.byteLength(page.html) > opts.maxBytes) {
            return { ok: false, error: `page > ${opts.maxBytes} bytes` };
        }
        return { ok: true, status: page.status, html: page.html };
    } finally {
        void client
            .send("Target.closeTarget", { targetId }, { timeoutMs: CLOSE_TAB_TIMEOUT_MS })
            .catch(() => undefined);
    }
};

export const renderPage: RenderPage = async (target, url, opts) => {
    active += 1;
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
    let b: Live | null = null;
    try {
        b = await raceAbort(ensure(target), opts.signal);
        return await renderIn(b, url, opts);
    } catch (error) {
        if (opts.signal.aborted) return { ok: false, error: "aborted" };
        // A browser that stopped answering is replaced rather than reused.
        if (b !== null && error instanceof CdpError && error.kind !== "protocol") retire(b);
        return { ok: false, error: message(error) };
    } finally {
        active -= 1;
        armIdle();
    }
};

export const shutdownBrowser = (): void => {
    generation += 1;
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
    if (live !== null) retire(live);
};

export const browserRunning = (): boolean => live !== null;
