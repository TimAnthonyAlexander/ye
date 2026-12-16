import { peekMonitorManager } from "../monitors/index.ts";
import { getBackgroundSubagentManager } from "../subagents/background.ts";
import { peekBackgroundManager } from "./bash/background.ts";

// Claude Code renamed tools Ye still ships under the old names, and Claude
// models call the new names whatever list they are handed. A call is rewritten
// to the tool it means before the permission gate, so permission rules, hooks
// (YE_TOOL_NAME) and the transcript all see one canonical name and no second
// tool is ever advertised. History keeps the model's verbatim call.
const RENAMES: Readonly<Record<string, string>> = {
    Agent: "Task",
};

const STOP_ID_KEYS = ["task_id", "shell_id", "agent_id", "id", "name"] as const;

const stopTargetId = (args: unknown): string | undefined => {
    if (typeof args !== "object" || args === null) return undefined;
    const record = args as Record<string, unknown>;
    for (const key of STOP_ID_KEYS) {
        const value = record[key];
        if (typeof value === "string" && value.trim().length > 0) return value.trim();
    }
    return undefined;
};

// Claude Code's TaskStop takes any background id — a shell, a monitor, or an
// agent by id or name. Ye has one kill tool per kind, so the id decides which.
// An id that matches nothing stays `TaskStop`, an unadvertised tool whose only
// job is to say so and list what is running.
const routeTaskStop = (args: unknown, sessionId: string): { name: string; args: unknown } => {
    const id = stopTargetId(args);
    if (id === undefined) return { name: "TaskStop", args };
    if (peekBackgroundManager(sessionId)?.poll(id) !== undefined) {
        return { name: "KillShell", args: { bash_id: id } };
    }
    if (
        peekMonitorManager(sessionId)
            ?.list()
            .some((m) => m.id === id)
    ) {
        return { name: "KillMonitor", args: { monitor_id: id } };
    }
    const agent = getBackgroundSubagentManager(sessionId).find(id);
    if (typeof agent !== "string") return { name: "KillAgent", args: { task_id: agent.id } };
    return { name: "TaskStop", args: { task_id: id } };
};

export const resolveToolAlias = <T extends { readonly name: string; readonly args: unknown }>(
    call: T,
    sessionId: string,
): T => {
    const renamed = RENAMES[call.name];
    if (renamed !== undefined) return { ...call, name: renamed };
    if (call.name === "TaskStop") return { ...call, ...routeTaskStop(call.args, sessionId) };
    return call;
};
