import { afterEach, describe, expect, test } from "bun:test";
// The registry first: entering the tool graph through a tool module closes the
// registry → tool import cycle before the registry's tool list exists.
import "../registry.ts";
import type { Config } from "../../config/index.ts";
import type { Provider } from "../../providers/index.ts";
import { cancelScheduledWakeup, getScheduledWakeup } from "../../pipeline/scheduledWakeup.ts";
import { SendMessageTool } from "../sendMessage/index.ts";
import type { SubagentToolContext, ToolContext } from "../types.ts";
import { ScheduleWakeupTool } from "./index.ts";

const SESSION = "schedule-wakeup-tool-test";

const provider = {} as Provider;
const config = { defaultModel: { provider: "x", model: "m" } } as unknown as Config;

const parent: SubagentToolContext = {
    projectId: "p",
    projectRoot: "/tmp",
    parentSessionId: SESSION,
    contextWindow: 100_000,
    provider,
    config,
    parentHistory: [],
};

const ctx = (overrides: Partial<ToolContext> = {}): ToolContext => ({
    cwd: "/tmp",
    signal: new AbortController().signal,
    sessionId: SESSION,
    projectId: "p",
    turnIndex: 0,
    turnState: { readFiles: new Map(), todos: [] },
    provider,
    config,
    activeModel: "m",
    headless: false,
    log: () => {},
    subagentContext: parent,
    ...overrides,
});

afterEach(() => {
    cancelScheduledWakeup(SESSION);
});

describe("ScheduleWakeupTool", () => {
    test("SW1 schedules, replaces, and stops", async () => {
        const first = await ScheduleWakeupTool.execute(
            { delaySeconds: 120, reason: "check CI" },
            ctx(),
        );
        expect(first.ok).toBe(true);
        expect(getScheduledWakeup(SESSION)?.reason).toBe("check CI");

        const second = await ScheduleWakeupTool.execute(
            { delaySeconds: 60, reason: "check deploy" },
            ctx(),
        );
        expect(second.ok && second.value).toContain("replaces the previous pending wakeup");

        const stop = await ScheduleWakeupTool.execute({ stop: true }, ctx());
        expect(stop.ok && stop.value).toContain("Cancelled");
        expect(getScheduledWakeup(SESSION)).toBeUndefined();
    });

    test("SW2 headless clamps the delay and says so", async () => {
        const r = await ScheduleWakeupTool.execute(
            { delaySeconds: 3600, reason: "later" },
            ctx({ headless: true }),
        );
        expect(r.ok && r.value).toContain("clamped to 300s");
        const w = getScheduledWakeup(SESSION)!;
        expect(w.dueAt - w.scheduledAt).toBe(300_000);
    });

    test("SW3 refused inside a subagent", async () => {
        const { subagentContext: _omit, ...rest } = ctx();
        const r = await ScheduleWakeupTool.execute(
            { delaySeconds: 60, reason: "x" },
            rest as ToolContext,
        );
        expect(r.ok).toBe(false);
    });
});

describe("SendMessageTool", () => {
    test("SM1 refused inside a subagent", async () => {
        const { subagentContext: _omit, ...rest } = ctx();
        const r = await SendMessageTool.execute(
            { to: "subagent-1", message: "hi" },
            rest as ToolContext,
        );
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain("recursion guard");
    });

    test("SM2 an unknown agent is named in the error", async () => {
        const r = await SendMessageTool.execute({ to: "subagent-404", message: "hi" }, ctx());
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain('"subagent-404"');
    });
});
