import type { Subprocess } from "bun";
import type { McpTransportSpec } from "./config.ts";
import { readSse } from "./sse.ts";

export interface JsonRpcMessage {
    readonly jsonrpc: "2.0";
    readonly id?: string | number;
    readonly method?: string;
    readonly params?: unknown;
    readonly result?: unknown;
    readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown };
}

export interface TransportHandlers {
    onMessage(message: JsonRpcMessage): void;
    // Fired once, when the connection is gone for good. Every pending request
    // is rejected with this reason.
    onClose(reason: string): void;
}

export interface Transport {
    start(handlers: TransportHandlers): Promise<void>;
    send(message: JsonRpcMessage): Promise<void>;
    setProtocolVersion(version: string): void;
    close(): Promise<void>;
}

const isMessage = (v: unknown): v is JsonRpcMessage =>
    typeof v === "object" && v !== null && (v as { jsonrpc?: unknown }).jsonrpc === "2.0";

const parseMessages = (text: string): readonly JsonRpcMessage[] => {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return [];
    }
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.filter(isMessage);
};

const STDERR_TAIL = 20;

// Newline-delimited JSON-RPC over a child's stdin/stdout. The child gets its
// own process group, so `npx` and the node it starts die together.
export class StdioTransport implements Transport {
    private proc: Subprocess<"pipe", "pipe", "pipe"> | undefined;
    private readonly stderr: string[] = [];
    private closing = false;

    constructor(
        private readonly spec: Extract<McpTransportSpec, { type: "stdio" }>,
        private readonly cwd: string,
    ) {}

    get pid(): number | undefined {
        return this.proc?.pid;
    }

    async start(handlers: TransportHandlers): Promise<void> {
        try {
            this.proc = Bun.spawn({
                cmd: [this.spec.command, ...this.spec.args],
                cwd: this.cwd,
                env: { ...process.env, ...this.spec.env },
                stdin: "pipe",
                stdout: "pipe",
                stderr: "pipe",
                detached: process.platform !== "win32",
            });
        } catch (error) {
            throw new Error(
                `could not start \`${this.spec.command}\`: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
        const proc = this.proc;
        void this.readLines(proc.stdout, (line) => {
            for (const m of parseMessages(line)) handlers.onMessage(m);
        });
        void this.readLines(proc.stderr, (line) => {
            if (line.trim() === "") return;
            this.stderr.push(line);
            if (this.stderr.length > STDERR_TAIL) this.stderr.shift();
        });
        void proc.exited.then((code) => {
            if (this.closing) return;
            const tail = this.stderr.slice(-3).join(" | ");
            handlers.onClose(`server exited with code ${code}${tail ? `: ${tail}` : ""}`);
        });
    }

    private async readLines(
        stream: ReadableStream<Uint8Array>,
        onLine: (line: string) => void,
    ): Promise<void> {
        const decoder = new TextDecoder();
        let buffer = "";
        try {
            for await (const chunk of stream) {
                buffer += decoder.decode(chunk, { stream: true });
                let nl: number;
                while ((nl = buffer.indexOf("\n")) !== -1) {
                    onLine(buffer.slice(0, nl).replace(/\r$/, ""));
                    buffer = buffer.slice(nl + 1);
                }
            }
        } catch {
            // The pipe closes when the child dies; exit is reported by `exited`.
        }
        if (buffer.length > 0) onLine(buffer);
    }

    async send(message: JsonRpcMessage): Promise<void> {
        const proc = this.proc;
        if (!proc) throw new Error("transport not started");
        proc.stdin.write(`${JSON.stringify(message)}\n`);
        await proc.stdin.flush();
    }

    setProtocolVersion(): void {}

    async close(): Promise<void> {
        const proc = this.proc;
        if (!proc || this.closing) return;
        this.closing = true;
        try {
            await proc.stdin.end();
        } catch {
            // Already closed.
        }
        killTree(proc, "SIGTERM");
        const exited = await Promise.race([
            proc.exited.then(() => true),
            Bun.sleep(2000).then(() => false),
        ]);
        if (!exited) killTree(proc, "SIGKILL");
    }

    killNow(): void {
        if (this.proc) killTree(this.proc, "SIGKILL");
    }
}

const killTree = (proc: Subprocess, signal: NodeJS.Signals): void => {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    try {
        if (process.platform !== "win32") process.kill(-proc.pid, signal);
        else proc.kill(signal);
    } catch {
        try {
            proc.kill(signal);
        } catch {
            // Gone.
        }
    }
};

const errorFor = (message: JsonRpcMessage, text: string): JsonRpcMessage | null =>
    message.id === undefined
        ? null
        : { jsonrpc: "2.0", id: message.id, error: { code: -32000, message: text } };

const httpError = async (res: Response): Promise<string> => {
    let body = "";
    try {
        body = (await res.text()).trim().slice(0, 300);
    } catch {
        // No body.
    }
    if (res.status === 401 || res.status === 403) {
        return `HTTP ${res.status}: the server wants authentication. OAuth sign-in is not supported yet; set an Authorization header in the server's config${body ? ` (${body})` : ""}`;
    }
    return `HTTP ${res.status}${body ? `: ${body}` : ""}`;
};

// Streamable HTTP (MCP 2025-03-26+): every client message is a POST; the
// answer is either one JSON body or an event stream carrying it.
export class HttpTransport implements Transport {
    private handlers: TransportHandlers | undefined;
    private sessionId: string | undefined;
    private protocolVersion: string | undefined;
    private readonly abort = new AbortController();
    private closed = false;

    constructor(private readonly spec: Extract<McpTransportSpec, { type: "http" | "sse" }>) {}

    async start(handlers: TransportHandlers): Promise<void> {
        this.handlers = handlers;
    }

    private headers(): Record<string, string> {
        return {
            ...this.spec.headers,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
            ...(this.protocolVersion ? { "mcp-protocol-version": this.protocolVersion } : {}),
        };
    }

    async send(message: JsonRpcMessage): Promise<void> {
        const handlers = this.handlers;
        if (!handlers) throw new Error("transport not started");
        let res: Response;
        try {
            res = await fetch(this.spec.url, {
                method: "POST",
                headers: this.headers(),
                body: JSON.stringify(message),
                signal: this.abort.signal,
            });
        } catch (error) {
            if (this.closed) return;
            const err = errorFor(
                message,
                `request failed: ${error instanceof Error ? error.message : String(error)}`,
            );
            if (err) handlers.onMessage(err);
            return;
        }
        const session = res.headers.get("mcp-session-id");
        if (session) this.sessionId = session;
        if (res.status === 404 && this.sessionId && message.method !== "initialize") {
            this.closed = true;
            handlers.onClose("the server ended the session");
            return;
        }
        if (!res.ok) {
            const err = errorFor(message, await httpError(res));
            if (err) handlers.onMessage(err);
            return;
        }
        if (res.status === 202 || !res.body) return;
        const type = res.headers.get("content-type") ?? "";
        if (type.includes("text/event-stream")) {
            void this.consume(res.body);
            return;
        }
        for (const m of parseMessages(await res.text())) handlers.onMessage(m);
    }

    private async consume(body: ReadableStream<Uint8Array>): Promise<void> {
        try {
            for await (const ev of readSse(body)) {
                if (ev.event !== "message") continue;
                for (const m of parseMessages(ev.data)) this.handlers?.onMessage(m);
            }
        } catch {
            // A dropped stream leaves its request pending until it times out.
        }
    }

    setProtocolVersion(version: string): void {
        this.protocolVersion = version;
    }

    async close(): Promise<void> {
        if (this.closed) return;
        this.closed = true;
        this.abort.abort();
        if (!this.sessionId) return;
        try {
            await fetch(this.spec.url, {
                method: "DELETE",
                headers: this.headers(),
                signal: AbortSignal.timeout(2000),
            });
        } catch {
            // Best effort: the session expires on the server anyway.
        }
    }
}

// The deprecated HTTP+SSE transport (MCP 2024-11-05): one GET stream that
// first names a POST endpoint, then carries every server message.
export class SseTransport implements Transport {
    private handlers: TransportHandlers | undefined;
    private endpoint: string | undefined;
    private readonly abort = new AbortController();
    private closed = false;

    constructor(private readonly spec: Extract<McpTransportSpec, { type: "http" | "sse" }>) {}

    async start(handlers: TransportHandlers): Promise<void> {
        this.handlers = handlers;
        const res = await fetch(this.spec.url, {
            headers: { ...this.spec.headers, accept: "text/event-stream" },
            signal: this.abort.signal,
        });
        if (!res.ok || !res.body) throw new Error(await httpError(res));
        const events = readSse(res.body);
        while (this.endpoint === undefined) {
            const next = await events.next();
            if (next.done) throw new Error("stream ended before the server named its endpoint");
            if (next.value.event === "endpoint") {
                this.endpoint = new URL(next.value.data.trim(), this.spec.url).href;
            }
        }
        void this.pump(events);
    }

    private async pump(events: AsyncGenerator<{ event: string; data: string }>): Promise<void> {
        try {
            for await (const ev of events) {
                if (ev.event !== "message") continue;
                for (const m of parseMessages(ev.data)) this.handlers?.onMessage(m);
            }
        } catch {
            // Reported below.
        }
        if (!this.closed) {
            this.closed = true;
            this.handlers?.onClose("the event stream ended");
        }
    }

    async send(message: JsonRpcMessage): Promise<void> {
        const handlers = this.handlers;
        if (!handlers || !this.endpoint) throw new Error("transport not started");
        try {
            const res = await fetch(this.endpoint, {
                method: "POST",
                headers: { ...this.spec.headers, "content-type": "application/json" },
                body: JSON.stringify(message),
                signal: this.abort.signal,
            });
            if (!res.ok) {
                const err = errorFor(message, await httpError(res));
                if (err) handlers.onMessage(err);
            }
        } catch (error) {
            if (this.closed) return;
            const err = errorFor(
                message,
                `request failed: ${error instanceof Error ? error.message : String(error)}`,
            );
            if (err) handlers.onMessage(err);
        }
    }

    setProtocolVersion(): void {}

    async close(): Promise<void> {
        this.closed = true;
        this.abort.abort();
    }
}

export const createTransport = (spec: McpTransportSpec, cwd: string): Transport => {
    if (spec.type === "stdio") return new StdioTransport(spec, cwd);
    if (spec.type === "sse") return new SseTransport(spec);
    return new HttpTransport(spec);
};
