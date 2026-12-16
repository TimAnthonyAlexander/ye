import type { PermissionPromptPayload } from "../permissions/index.ts";
import { summarizeArgs } from "./toolSummary.ts";

// The msg of a blocked status: what the user is being asked to approve.
export const permissionStatusLine = (payload: PermissionPromptPayload): string => {
    if (payload.reason === "exit_plan_mode") return "Approve the plan";
    if (payload.reason === "enter_plan_mode") return "Switch to plan mode?";
    const { name, args } = payload.toolCall;
    const arg = summarizeArgs(name, args);
    return arg.length > 0 ? `Allow ${name}: ${arg}` : `Allow ${name}`;
};

// The msg of a done status: the reply's first line, without markdown markers.
export const replyStatusLine = (reply: string): string => {
    const first = reply.split("\n").find((line) => line.trim().length > 0) ?? "";
    return first
        .replace(/^\s*(#+|>|[-*+]|\d+\.)\s+/, "")
        .replace(/\*\*|`/g, "")
        .trim();
};
