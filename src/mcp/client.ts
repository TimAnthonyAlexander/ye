import { CURRENT_VERSION } from "../update/version.ts";
import type { JsonRpcMessage, Transport } from "./transport.ts";

export const PROTOCOL_VERSION = "2025-06-18";

export interface McpToolInfo {
    readonly name: string;
    readonly title?: string;
    readonly description?: string;
    readonly inputSchema?: unknown;
    readonly annotations?: {
        readonly readOnlyHint?: boolean;
        readonly destructiveHint?: boolean;
        readonly title?: string;
    };
}

export interface McpContentBlock {
    readonly type: string;
    readonly text?: string;
    readonly data?: string;
    readonly mimeType?: string;
    readonly uri?: string;
    readonly name?: string;
    readonly resource?: {
        readonly uri?: string;
        readonly text?: string;
        readonly blob?: string;
        readonly mimeType?: string;
    };
}

export interface McpCallResult {
    readonly content?: readonly McpContentBlock[];
    readonly structuredContent?: unknown;
    readonly isError?: boolean;
}

export interface InitializeResult {
    readonly protocolVersion: string;
    readonly serverInfo?: { readonly name?: string; readonly version?: string };
    readonly instructions?: string;
    readonly capabilities?: { readonly tools?: { readonly listChanged?: boolean } };
}

export class McpError extends Error {
    constructor(
        readonly code: number,
        message: string,
    ) {
        super(message);
    }
}

// Raised for every pending and later request once the transport is gone, so
// the manager can tell "reconnect and retry" from "the tool failed".
export class McpClosedError extends Error {}

export interface RequestOptions {
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
    readonly onProgress?: (progress: number, total?: number, message?: string) => void;
}

interface Pending {
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: Error) => void;
    readonly onProgress?: RequestOptions["onProgress"];
}

export interface ClientHooks {
    readonly onToolsChanged?: () => void;
    readonly onClose?: (reason: string) => void;
}

export class McpClient {
    private nextId = 1;
    private readonly pending = new Map<string | number, Pending>();
    private closeReason: string | undefined;

    constructor(
        private readonly transport: Transport,
        private readonly hooks: ClientHooks = {},
    ) {}

    get closed(): boolean {
        return this.closeReason !== undefined;
    }

    async connect(timeoutMs: number): Promise<InitializeResult> {
        await this.transport.start({
            onMessage: (m) => this.handle(m),
            onClose: (reason) => this.shutdown(reason),
        });
        const result = (await this.request(
            "initialize",
            {
                protocolVersion: PROTOCOL_VERSION,
                capabilities: {},
                clientInfo: { name: "ye", version: CURRENT_VERSION },
            },
            { timeoutMs },
        )) as InitializeResult;
        this.transport.setProtocolVersion(result.protocolVersion ?? PROTOCOL_VERSION);
        await this.notify("notifications/initialized");
        return result;
    }

    async listTools(timeoutMs: number): Promise<readonly McpToolInfo[]> {
        const tools: McpToolInfo[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 100; page += 1) {
            const result = (await this.request("tools/list", cursor ? { cursor } : {}, {
                timeoutMs,
            })) as { tools?: McpToolInfo[]; nextCursor?: string };
            tools.push(...(result.tools ?? []));
            if (!result.nextCursor) break;
            cursor = result.nextCursor;
        }
        return tools;
    }

    callTool(name: string, args: unknown, opts: RequestOptions): Promise<McpCallResult> {
        return this.request(
            "tools/call",
            { name, arguments: args ?? {} },
            opts,
        ) as Promise<McpCallResult>;
    }

    request(method: string, params: unknown, opts: RequestOptions = {}): Promise<unknown> {
        if (this.closeReason !== undefined) {
            return Promise.reject(new McpClosedError(this.closeReason));
        }
        const id = this.nextId++;
        const withProgress =
            opts.onProgress && typeof params === "object" && params !== null
                ? { ...params, _meta: { progressToken: id } }
                : params;
        return new Promise<unknown>((resolve, reject) => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const onAbort = (): void => {
                finish();
                void this.notify("notifications/cancelled", { requestId: id, reason: "aborted" });
                reject(new Error("aborted"));
            };
            const finish = (): void => {
                this.pending.delete(id);
                if (timer) clearTimeout(timer);
                opts.signal?.removeEventListener("abort", onAbort);
            };
            if (opts.signal?.aborted) {
                reject(new Error("aborted"));
                return;
            }
            this.pending.set(id, {
                resolve: (v) => {
                    finish();
                    resolve(v);
                },
                reject: (e) => {
                    finish();
                    reject(e);
                },
                ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
            });
            if (opts.timeoutMs !== undefined) {
                timer = setTimeout(() => {
                    finish();
                    void this.notify("notifications/cancelled", {
                        requestId: id,
                        reason: "timeout",
                    });
                    reject(
                        new McpError(
                            -32001,
                            `${method} timed out after ${Math.round(opts.timeoutMs! / 1000)}s`,
                        ),
                    );
                }, opts.timeoutMs);
            }
            opts.signal?.addEventListener("abort", onAbort, { once: true });
            this.transport
                .send({ jsonrpc: "2.0", id, method, params: withProgress })
                .catch((error: unknown) =>
                    this.pending
                        .get(id)
                        ?.reject(error instanceof Error ? error : new Error(String(error))),
                );
        });
    }

    async notify(method: string, params?: unknown): Promise<void> {
        if (this.closeReason !== undefined) return;
        try {
            await this.transport.send({
                jsonrpc: "2.0",
                method,
                ...(params !== undefined ? { params } : {}),
            });
        } catch {
            // A notification has no one to report to.
        }
    }

    private handle(m: JsonRpcMessage): void {
        if (m.method !== undefined && m.id !== undefined) {
            void this.answerServerRequest(m.id, m.method);
            return;
        }
        if (m.method !== undefined) {
            this.handleNotification(m.method, m.params);
            return;
        }
        if (m.id === undefined) return;
        const p = this.pending.get(m.id);
        if (!p) return;
        if (m.error) p.reject(new McpError(m.error.code, m.error.message));
        else p.resolve(m.result);
    }

    private handleNotification(method: string, params: unknown): void {
        if (method === "notifications/tools/list_changed") {
            this.hooks.onToolsChanged?.();
            return;
        }
        if (method === "notifications/progress" && typeof params === "object" && params !== null) {
            const p = params as {
                progressToken?: string | number;
                progress?: number;
                total?: number;
                message?: string;
            };
            if (p.progressToken === undefined) return;
            this.pending.get(p.progressToken)?.onProgress?.(p.progress ?? 0, p.total, p.message);
        }
    }

    // Ye declares no client capabilities (roots, sampling, elicitation), so the
    // only server request it answers is ping.
    private async answerServerRequest(id: string | number, method: string): Promise<void> {
        const reply: JsonRpcMessage =
            method === "ping"
                ? { jsonrpc: "2.0", id, result: {} }
                : {
                      jsonrpc: "2.0",
                      id,
                      error: { code: -32601, message: `method not supported: ${method}` },
                  };
        try {
            await this.transport.send(reply);
        } catch {
            // Connection gone; the close handler reports it.
        }
    }

    private shutdown(reason: string): void {
        if (this.closeReason !== undefined) return;
        this.closeReason = reason;
        for (const p of [...this.pending.values()]) p.reject(new McpClosedError(reason));
        this.pending.clear();
        this.hooks.onClose?.(reason);
    }

    async close(): Promise<void> {
        this.shutdown("closed");
        await this.transport.close();
    }
}
