import { afterEach, describe, expect, test } from "bun:test";
import type { Server, ServerWebSocket } from "bun";
import { CdpClient, CdpError } from "./cdp.ts";

interface Incoming {
    readonly id: number;
    readonly method: string;
    readonly params: Record<string, unknown>;
    readonly sessionId?: string;
}

type Behaviour = (msg: Incoming, ws: ServerWebSocket<unknown>) => void;

// A fake browser endpoint speaking real CDP framing over a real websocket, so
// the client is exercised against the same transport Chrome uses.
const fakeBrowser = (behave: Behaviour): { server: Server<unknown>; url: string } => {
    const server = Bun.serve({
        port: 0,
        fetch(req, srv) {
            return srv.upgrade(req) ? undefined : new Response("no", { status: 400 });
        },
        websocket: {
            message(ws, data) {
                behave(JSON.parse(String(data)) as Incoming, ws);
            },
        },
    });
    return { server, url: `ws://127.0.0.1:${server.port}/devtools/browser/fake` };
};

const reply = (ws: ServerWebSocket<unknown>, body: Record<string, unknown>): void => {
    ws.send(JSON.stringify(body));
};

let open: { server: Server<unknown>; client?: CdpClient }[] = [];

afterEach(() => {
    for (const o of open) {
        o.client?.close();
        o.server.stop(true);
    }
    open = [];
});

const connect = async (behave: Behaviour): Promise<CdpClient> => {
    const { server, url } = fakeBrowser(behave);
    const entry: { server: Server<unknown>; client?: CdpClient } = { server };
    open.push(entry);
    entry.client = await CdpClient.connect(url, 2000);
    return entry.client;
};

describe("CdpClient", () => {
    test("matches responses to requests by id, whatever order they arrive in", async () => {
        const held: Incoming[] = [];
        const client = await connect((msg, ws) => {
            held.push(msg);
            if (held.length === 2) {
                for (const m of [...held].reverse()) {
                    reply(ws, { id: m.id, result: { echo: m.method } });
                }
            }
        });
        const [a, b] = await Promise.all([client.send("A.one"), client.send("B.two")]);
        expect(a).toEqual({ echo: "A.one" });
        expect(b).toEqual({ echo: "B.two" });
    });

    test("sessionId travels with the command", async () => {
        let seen: Incoming | undefined;
        const client = await connect((msg, ws) => {
            seen = msg;
            reply(ws, { id: msg.id, result: {} });
        });
        await client.send("Page.enable", { x: 1 }, { sessionId: "S1" });
        expect(seen).toMatchObject({ method: "Page.enable", params: { x: 1 }, sessionId: "S1" });
    });

    test("failures carry a kind: a refusal is not a dead browser", async () => {
        const refusing = await connect((msg, ws) =>
            reply(ws, { id: msg.id, error: { code: -32000, message: "nope" } }),
        );
        const refused = await refusing.send("X.y").catch((e: unknown) => e);
        expect(refused instanceof CdpError && refused.kind).toBe("protocol");

        const silent = await connect(() => {});
        const timedOut = await silent.send("X.y", {}, { timeoutMs: 20 }).catch((e: unknown) => e);
        expect(timedOut instanceof CdpError && timedOut.kind).toBe("timeout");
    });

    test("a protocol error rejects with the method and message", async () => {
        const client = await connect((msg, ws) =>
            reply(ws, { id: msg.id, error: { code: -32000, message: "No target with given id" } }),
        );
        await expect(client.send("Target.closeTarget")).rejects.toThrow(
            "Target.closeTarget: No target with given id",
        );
    });

    test("events reach handlers and waitFor filters by session", async () => {
        const client = await connect((msg, ws) => {
            reply(ws, { method: "Page.loadEventFired", params: { t: 1 }, sessionId: "other" });
            reply(ws, { method: "Page.loadEventFired", params: { t: 2 }, sessionId: "mine" });
            reply(ws, { id: msg.id, result: {} });
        });
        const all: unknown[] = [];
        const off = client.on("Page.loadEventFired", (p) => all.push(p));
        const waited = client.waitFor("Page.loadEventFired", {
            sessionId: "mine",
            timeoutMs: 1000,
        });
        await client.send("Page.navigate");
        expect(await waited).toEqual({ t: 2 });
        expect(all).toEqual([{ t: 1 }, { t: 2 }]);
        off();
    });

    test("an unanswered call times out", async () => {
        const client = await connect(() => {});
        const started = Date.now();
        await expect(client.send("Browser.getVersion", {}, { timeoutMs: 100 })).rejects.toThrow(
            "no answer within 100ms",
        );
        expect(Date.now() - started).toBeLessThan(1000);
    });

    test("waitFor times out", async () => {
        const client = await connect(() => {});
        await expect(client.waitFor("Page.loadEventFired", { timeoutMs: 50 })).rejects.toThrow(
            "not seen within 50ms",
        );
    });

    test("an abort rejects the pending call", async () => {
        const client = await connect(() => {});
        const ac = new AbortController();
        const pending = client.send("Runtime.evaluate", {}, { signal: ac.signal, timeoutMs: 5000 });
        ac.abort();
        await expect(pending).rejects.toThrow("aborted");
    });

    test("a server dying mid-call rejects every pending call and later ones", async () => {
        const client = await connect((_msg, ws) => ws.close());
        const closed: string[] = [];
        client.onClose((r) => closed.push(r));
        const waited = client
            .waitFor("Page.loadEventFired", { timeoutMs: 5000 })
            .catch((e: unknown) => e);
        await expect(client.send("Page.navigate", {}, { timeoutMs: 5000 })).rejects.toThrow(
            "connection closed",
        );
        expect(String(await waited)).toContain("connection closed");
        expect(client.closed).toBe(true);
        expect(closed).toHaveLength(1);
        await expect(client.send("Page.enable")).rejects.toThrow("connection closed");
    });

    test("connecting to nothing fails instead of hanging", async () => {
        const { server, url } = fakeBrowser(() => {});
        server.stop(true);
        await expect(CdpClient.connect(url, 1000)).rejects.toThrow(/cdp connect/);
    });
});
