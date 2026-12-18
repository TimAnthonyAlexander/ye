import {
    cancelScheduledWakeup,
    clampWakeupDelay,
    getScheduledWakeup,
    MAX_WAKEUP_DELAY_SEC,
    MIN_WAKEUP_DELAY_SEC,
    scheduleWakeup,
} from "../../pipeline/scheduledWakeup.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";

interface ScheduleWakeupArgs {
    readonly delaySeconds?: number;
    readonly reason?: string;
    readonly prompt?: string;
    readonly stop?: boolean;
}

const execute = async (rawArgs: unknown, ctx: ToolContext): Promise<ToolResult<string>> => {
    const v = validateArgs<ScheduleWakeupArgs>(rawArgs, ScheduleWakeupTool.schema);
    if (!v.ok) return v;

    // Wakeups are keyed by session and only the main chain's session is ever
    // waited on; a subagent's would never fire.
    if (!ctx.subagentContext) {
        return {
            ok: false,
            error: "ScheduleWakeup is not available in this context (main conversation only).",
        };
    }

    const { delaySeconds, reason, prompt, stop } = v.value;
    if (stop === true) {
        const cancelled = cancelScheduledWakeup(ctx.sessionId);
        return {
            ok: true,
            value: cancelled
                ? `Cancelled the pending wakeup (${cancelled.reason}). The loop has ended.`
                : "No wakeup was pending; nothing to cancel.",
        };
    }
    if (delaySeconds === undefined || reason === undefined || reason.trim().length === 0) {
        return {
            ok: false,
            error: "ScheduleWakeup needs delaySeconds and reason, or stop: true to cancel.",
        };
    }

    const seconds = clampWakeupDelay(delaySeconds, ctx.headless);
    const replaced = getScheduledWakeup(ctx.sessionId);
    scheduleWakeup(ctx.sessionId, {
        reason: reason.trim(),
        delaySeconds: seconds,
        ...(prompt !== undefined ? { prompt } : {}),
    });

    const lines = [
        `Wakeup scheduled in ${seconds}s: ${reason.trim()}.`,
        ...(replaced ? [`It replaces the previous pending wakeup (${replaced.reason}).`] : []),
        ...(seconds !== Math.round(delaySeconds)
            ? [
                  ctx.headless
                      ? `The delay was clamped to ${seconds}s: a headless (-p) run allows ${MIN_WAKEUP_DELAY_SEC}s to 300s.`
                      : `The delay was clamped to ${seconds}s (allowed ${MIN_WAKEUP_DELAY_SEC}s to ${MAX_WAKEUP_DELAY_SEC}s).`,
              ]
            : []),
        "END YOUR TURN now. You will be woken with the reason in a <system-reminder>. " +
            "A message from the user does not cancel it; only stop: true, Ctrl+C or /clear do.",
    ];
    return { ok: true, value: lines.join("\n") };
};

export const ScheduleWakeupTool: Tool = {
    name: "ScheduleWakeup",
    description:
        "Pace your own loop: resume this conversation after a delay instead of waiting now. " +
        `Give delaySeconds (${MIN_WAKEUP_DELAY_SEC}-${MAX_WAKEUP_DELAY_SEC}) and a short reason; ` +
        "optionally a prompt saying what to do when you wake. Then end your turn — you are woken " +
        "with the reason in a <system-reminder>. Only one wakeup is pending at a time: a new call " +
        "replaces it, and stop: true cancels it. A message from the user does not cancel it. Use it " +
        "for work that needs checking again later (a deploy, a CI run, a long job); for a shell " +
        "condition you can poll, Monitor is cheaper.",
    annotations: { readOnlyHint: true },
    schema: {
        type: "object",
        properties: {
            delaySeconds: { type: "number" },
            reason: { type: "string" },
            prompt: { type: "string" },
            stop: { type: "boolean" },
        },
    },
    execute,
};
