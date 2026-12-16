import { getMonitorManager } from "../../monitors/index.ts";
import { getBackgroundManager } from "../bash/background.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";

// The subagent manager is imported lazily: it pulls in the whole pipeline, and a
// static import from a tool module closes the registry → tool cycle for anything
// that imports this tool first.
const running = async (sessionId: string): Promise<readonly string[]> => {
    const { getBackgroundSubagentManager } = await import("../../subagents/background.ts");
    const out: string[] = [];
    for (const task of getBackgroundManager(sessionId).allTasks()) {
        if (task.status === "running") out.push(`${task.id} (shell)`);
    }
    for (const task of getBackgroundSubagentManager(sessionId).allTasks()) {
        if (task.status === "running") out.push(`${task.id} (subagent, ${task.kind})`);
    }
    for (const task of getMonitorManager(sessionId).list()) {
        if (task.status === "running") out.push(`${task.id} (monitor)`);
    }
    return out;
};

// Reached only when resolveToolAlias could not match the id to a shell, monitor
// or subagent — a matching TaskStop has already been rewritten to the kill tool
// for its kind before the gate. It stops nothing, so it is read-only.
const execute = async (rawArgs: unknown, ctx: ToolContext): Promise<ToolResult<string>> => {
    const args = (typeof rawArgs === "object" && rawArgs !== null ? rawArgs : {}) as Record<
        string,
        unknown
    >;
    const id = typeof args["task_id"] === "string" ? args["task_id"] : undefined;
    const live = await running(ctx.sessionId);
    const listing =
        live.length > 0 ? `Running: ${live.join(", ")}.` : "Nothing is running in the background.";
    return {
        ok: false,
        error:
            id === undefined
                ? `TaskStop needs task_id: the id of a background shell, monitor or subagent. ${listing}`
                : `No background shell, monitor or subagent matches "${id}". ${listing}`,
    };
};

export const TaskStopTool: Tool = {
    name: "TaskStop",
    description:
        "Claude Code compatibility: stop a background shell, monitor or subagent by id. " +
        "Routed to KillShell, KillMonitor or KillAgent.",
    annotations: { readOnlyHint: true },
    schema: {
        type: "object",
        required: ["task_id"],
        properties: { task_id: { type: "string" } },
    },
    execute,
};
