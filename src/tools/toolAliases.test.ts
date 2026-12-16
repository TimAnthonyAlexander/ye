import { afterEach, describe, expect, test } from "bun:test";
import { destroyMonitorManager, getMonitorManager } from "../monitors/index.ts";
import { destroyBackgroundManager, getBackgroundManager } from "./bash/background.ts";
import { listTools } from "./registry.ts";
import { TaskStopTool } from "./taskStop/index.ts";
import { resolveToolAlias } from "./toolAliases.ts";

const SESSION = "tool-aliases-test";
const call = (name: string, args: unknown) => ({ id: "1", name, args });

afterEach(() => {
    destroyBackgroundManager(SESSION);
    destroyMonitorManager(SESSION);
});

describe("resolveToolAlias", () => {
    test("T1 Agent reaches Task, args untouched for the arg-alias pass", () => {
        const out = resolveToolAlias(
            call("Agent", { subagent_type: "Explore", prompt: "find it" }),
            SESSION,
        );
        expect(out.name).toBe("Task");
        expect(out.args).toEqual({ subagent_type: "Explore", prompt: "find it" });
    });

    test("T2 other names pass through as the same object", () => {
        const input = call("Read", { path: "/a" });
        expect(resolveToolAlias(input, SESSION)).toBe(input);
    });

    test("T3 TaskStop on a background shell id routes to KillShell", () => {
        const id = getBackgroundManager(SESSION).start("sleep 30", "/tmp", 60_000, "tc");
        const out = resolveToolAlias(call("TaskStop", { task_id: id }), SESSION);
        expect(out).toMatchObject({ name: "KillShell", args: { bash_id: id } });
    });

    test("T4 TaskStop accepts shell_id too", () => {
        const id = getBackgroundManager(SESSION).start("sleep 30", "/tmp", 60_000, "tc");
        const out = resolveToolAlias(call("TaskStop", { shell_id: id }), SESSION);
        expect(out).toMatchObject({ name: "KillShell", args: { bash_id: id } });
    });

    test("T5 TaskStop on a monitor id routes to KillMonitor", () => {
        const id = getMonitorManager(SESSION).start(
            { reason: "never", at: "2099-01-01T00:00:00Z" },
            "/tmp",
        );
        const out = resolveToolAlias(call("TaskStop", { task_id: id }), SESSION);
        expect(out).toMatchObject({ name: "KillMonitor", args: { monitor_id: id } });
    });

    test("T6 an id matching nothing stays TaskStop, which errors with what is running", async () => {
        const out = resolveToolAlias(call("TaskStop", { task_id: "bash-999" }), SESSION);
        expect(out.name).toBe("TaskStop");
        // TaskStopTool directly, not getTool: executeToolCalls.test mocks the
        // tools barrel process-globally, which reaches getTool in a full run.
        const result = await TaskStopTool.execute(out.args, {
            sessionId: SESSION,
        } as Parameters<typeof TaskStopTool.execute>[1]);
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.error).toContain(
                'No background shell, monitor or subagent matches "bash-999"',
            );
            expect(result.error).toContain("Nothing is running");
        }
    });

    test("T7 TaskStop is executable but never advertised", () => {
        expect(listTools().some((t) => t.name === "TaskStop")).toBe(false);
        expect(listTools().some((t) => t.name === "Agent")).toBe(false);
    });
});
