const DEFAULT_TIMEOUT_MS = 10_000;

export type CdpParams = Readonly<Record<string, unknown>>;

export interface SendOptions {
    readonly sessionId?: string;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
}

export interface WaitOptions {
    readonly sessionId?: string;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
}

type EventHandler = (params: CdpParams, sessionId: string | undefined) => void;

interface Pending {
    readonly method: string;
    readonly resolve: (value: CdpParams) => void;
    readonly reject: (error: Error) => void;
    readonly cleanup: () => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

export type CdpFailure = "protocol" | "timeout" | "closed" | "aborted";

// `kind` separates a browser that answered "no" (protocol) from one that
// stopped answering (timeout, closed): only the latter is worth replacing.
export class CdpError extends Error {
    readonly kind: CdpFailure;

    constructor(message: string, kind: CdpFailure) {
        super(message);
        this.kind = kind;
    }
}

// A minimal Chrome DevTools Protocol client over one browser-level websocket,
// using flattened sessions (`sessionId` on the message) so every tab shares it.
// Every call is bounded: a browser that stops answering costs one timeout, never
// a hung turn.
export class CdpClient {
    private readonly ws: WebSocket;
    private readonly pending = new Map<number, Pending>();
    private readonly handlers = new Map<string, Set<EventHandler>>();
    private readonly closeListeners = new Set<(reason: string) => void>();
    private nextId = 1;
    private closeReason: string | undefined;

    private constructor(ws: WebSocket) {
        this.ws = ws;
        ws.addEventListener("message", (ev) => this.handleMessage(ev.data));
        ws.addEventListener("close", () => this.handleClose("browser connection closed"));
        ws.addEventListener("error", () => this.handleClose("browser connection failed"));
    }

    static connect(url: string, timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<CdpClient> {
        return new Promise((resolve, reject) => {
            let ws: WebSocket;
            try {
                ws = new WebSocket(url);
            } catch (error) {
                reject(new CdpError(`cdp connect: ${String(error)}`, "closed"));
                return;
            }
            const timer = setTimeout(() => {
                ws.close();
                reject(new CdpError(`cdp connect: no answer within ${timeoutMs}ms`, "timeout"));
            }, timeoutMs);
            const onOpen = (): void => {
                clearTimeout(timer);
                ws.removeEventListener("error", onError);
                resolve(new CdpClient(ws));
            };
            const onError = (): void => {
                clearTimeout(timer);
                ws.removeEventListener("open", onOpen);
                reject(new CdpError(`cdp connect: websocket to ${url} failed`, "closed"));
            };
            ws.addEventListener("open", onOpen, { once: true });
            ws.addEventListener("error", onError, { once: true });
        });
    }

    get closed(): boolean {
        return this.closeReason !== undefined;
    }

    send(method: string, params: CdpParams = {}, opts: SendOptions = {}): Promise<CdpParams> {
        if (this.closeReason !== undefined) {
            return Promise.reject(new CdpError(`${method}: ${this.closeReason}`, "closed"));
        }
        if (opts.signal?.aborted)
            return Promise.reject(new CdpError(`${method}: aborted`, "aborted"));
        const id = this.nextId++;
        const limit = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        return new Promise<CdpParams>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.settle(id)?.reject(
                    new CdpError(`${method}: no answer within ${limit}ms`, "timeout"),
                );
            }, limit);
            const onAbort = (): void => {
                this.settle(id)?.reject(new CdpError(`${method}: aborted`, "aborted"));
            };
            opts.signal?.addEventListener("abort", onAbort, { once: true });
            this.pending.set(id, {
                method,
                resolve,
                reject,
                cleanup: () => {
                    clearTimeout(timer);
                    opts.signal?.removeEventListener("abort", onAbort);
                },
            });
            try {
                this.ws.send(
                    JSON.stringify({
                        id,
                        method,
                        params,
                        ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
                    }),
                );
            } catch (error) {
                this.settle(id)?.reject(
                    new CdpError(`${method}: send failed: ${String(error)}`, "closed"),
                );
            }
        });
    }

    on(method: string, handler: EventHandler): () => void {
        let set = this.handlers.get(method);
        if (set === undefined) {
            set = new Set();
            this.handlers.set(method, set);
        }
        set.add(handler);
        return () => {
            set.delete(handler);
        };
    }

    waitFor(method: string, opts: WaitOptions): Promise<CdpParams> {
        if (this.closeReason !== undefined) {
            return Promise.reject(new CdpError(`${method}: ${this.closeReason}`, "closed"));
        }
        return new Promise((resolve, reject) => {
            const finish = (fn: () => void): void => {
                off();
                offClose();
                clearTimeout(timer);
                opts.signal?.removeEventListener("abort", onAbort);
                fn();
            };
            const off = this.on(method, (params, sessionId) => {
                if (opts.sessionId !== undefined && sessionId !== opts.sessionId) return;
                finish(() => resolve(params));
            });
            const offClose = this.onClose((reason) =>
                finish(() => reject(new CdpError(`${method}: ${reason}`, "closed"))),
            );
            const timer = setTimeout(
                () =>
                    finish(() =>
                        reject(
                            new CdpError(
                                `${method}: not seen within ${opts.timeoutMs}ms`,
                                "timeout",
                            ),
                        ),
                    ),
                opts.timeoutMs,
            );
            const onAbort = (): void =>
                finish(() => reject(new CdpError(`${method}: aborted`, "aborted")));
            opts.signal?.addEventListener("abort", onAbort, { once: true });
        });
    }

    onClose(listener: (reason: string) => void): () => void {
        this.closeListeners.add(listener);
        return () => {
            this.closeListeners.delete(listener);
        };
    }

    close(): void {
        this.handleClose("browser connection closed");
        try {
            this.ws.close();
        } catch {
            // Already closed.
        }
    }

    private settle(id: number): Pending | undefined {
        const entry = this.pending.get(id);
        if (entry === undefined) return undefined;
        this.pending.delete(id);
        entry.cleanup();
        return entry;
    }

    private handleMessage(data: unknown): void {
        const text =
            typeof data === "string" ? data : new TextDecoder().decode(data as ArrayBuffer);
        let msg: unknown;
        try {
            msg = JSON.parse(text);
        } catch {
            return;
        }
        if (!isRecord(msg)) return;
        if (typeof msg.id === "number") {
            const entry = this.settle(msg.id);
            if (entry === undefined) return;
            if (isRecord(msg.error)) {
                const detail = typeof msg.error.message === "string" ? msg.error.message : "error";
                entry.reject(new CdpError(`${entry.method}: ${detail}`, "protocol"));
                return;
            }
            entry.resolve(isRecord(msg.result) ? msg.result : {});
            return;
        }
        if (typeof msg.method !== "string") return;
        const set = this.handlers.get(msg.method);
        if (set === undefined) return;
        const params = isRecord(msg.params) ? msg.params : {};
        const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : undefined;
        for (const handler of [...set]) handler(params, sessionId);
    }

    private handleClose(reason: string): void {
        if (this.closeReason !== undefined) return;
        this.closeReason = reason;
        for (const id of [...this.pending.keys()]) {
            const entry = this.settle(id);
            entry?.reject(new CdpError(`${entry.method}: ${reason}`, "closed"));
        }
        for (const listener of [...this.closeListeners]) listener(reason);
        this.closeListeners.clear();
    }
}
