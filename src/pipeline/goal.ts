import type { Config } from "../config/index.ts";
import { resolveInternalCall } from "../providers/internalCall.ts";
import type { Message, Provider } from "../providers/index.ts";
import { appendUsageRecord } from "../storage/usage.ts";
import type { SessionState } from "./state.ts";
import { systemNote } from "./systemNote.ts";

export const MAX_GOAL_CHARS = 4000;
// Checks in a row with no tool call between them: the model is answering the
// evaluator instead of working, so the chain stops and the goal stays set.
export const MAX_IDLE_CHECKS = 3;
const TRANSCRIPT_CHARS = 60_000;
const RESULT_CHARS = 2_000;

export interface GoalState {
    readonly condition: string;
    readonly setAt: number;
    checks: number;
    lastReason?: string;
    // Turns with a tool call since the last check, and checks in a row that
    // followed none.
    workSinceCheck: number;
    idleChecks: number;
    // Set when the idle guard stopped the chain; the next prompt clears it.
    paused: boolean;
}

export interface FinishedGoal {
    readonly condition: string;
    readonly outcome: "met" | "impossible";
    readonly durationMs: number;
    readonly checks: number;
    readonly reason: string;
}

export type GoalVerdict = "met" | "not_met" | "impossible";

export interface GoalCheck {
    readonly verdict: GoalVerdict;
    readonly reason: string;
}

export const newGoal = (condition: string, now = Date.now()): GoalState => ({
    condition,
    setAt: now,
    checks: 0,
    workSinceCheck: 0,
    idleChecks: 0,
    paused: false,
});

const CLEAR_WORDS: ReadonlySet<string> = new Set([
    "clear",
    "stop",
    "off",
    "reset",
    "none",
    "cancel",
]);

export type GoalCommand =
    | { readonly kind: "status" }
    | { readonly kind: "clear" }
    | { readonly kind: "set"; readonly condition: string }
    | { readonly kind: "error"; readonly message: string };

export const parseGoalArgs = (args: string): GoalCommand => {
    const condition = args.trim();
    if (condition.length === 0) return { kind: "status" };
    if (CLEAR_WORDS.has(condition.toLowerCase())) return { kind: "clear" };
    if (condition.length > MAX_GOAL_CHARS) {
        return {
            kind: "error",
            message: `A goal can be at most ${MAX_GOAL_CHARS} characters (this one is ${condition.length}).`,
        };
    }
    return { kind: "set", condition };
};

// Session-file events, so a resumed session gets its goal back.
export const GOAL_SET_EVENT = "goal.set";
export const GOAL_CLEARED_EVENT = "goal.cleared";

// The prompt that starts work the moment a goal is set.
export const goalDirective = (condition: string): string =>
    `Goal: ${condition}\n\nWork toward this goal now. Each time you stop, a separate model checks the goal against this conversation. It cannot run commands or read files, so make the evidence appear here: run the check that proves the goal and let its output show. If the goal cannot be met, say plainly why.`;

const notMetNote = (condition: string, reason: string): string =>
    systemNote(`The goal is not met yet: ${reason}\nKeep working toward it: ${condition}`);

const JUDGE_SYSTEM =
    "You check whether a goal has been reached in a coding session. You see only the session transcript; you cannot run anything. Judge from what the transcript shows, not from what the assistant claims without evidence. Reply with one JSON object and nothing else.";

const clip = (text: string, max: number): string =>
    text.length > max ? `${text.slice(0, max)}… (${text.length - max} more chars)` : text;

// The conversation as plain text, newest kept when it is too long.
export const renderTranscript = (history: readonly Message[]): string => {
    const lines: string[] = [];
    for (const m of history) {
        if (m.role === "system") continue;
        if (m.role === "tool") {
            lines.push(`[tool result]\n${clip(m.content ?? "", RESULT_CHARS)}`);
            continue;
        }
        if (m.role === "user") {
            lines.push(`[user]\n${m.content}`);
            continue;
        }
        if (m.content) lines.push(`[assistant]\n${m.content}`);
        for (const call of m.tool_calls ?? []) {
            lines.push(`[tool call] ${call.function.name} ${clip(call.function.arguments, 400)}`);
        }
    }
    const text = lines.join("\n\n");
    return text.length > TRANSCRIPT_CHARS
        ? `…(earlier conversation cut)\n\n${text.slice(-TRANSCRIPT_CHARS)}`
        : text;
};

export const judgeMessage = (condition: string, history: readonly Message[]): string =>
    `<goal>\n${condition.replace(/<\/?goal>/gi, "")}\n</goal>\n\n<transcript>\n${renderTranscript(history)}\n</transcript>\n\nHas the goal been reached? Reply with exactly one JSON object: {"verdict": "met" | "not_met" | "impossible", "reason": "<one sentence>"}. "met": the transcript shows the goal holds now. "not_met": it does not yet; the reason names what is still missing. "impossible": it can never be reached, for example it contradicts itself or depends on something that cannot exist. A turn or time limit in the goal that has run out counts as met.`;

const VERDICTS: readonly GoalVerdict[] = ["met", "not_met", "impossible"];

export const parseVerdict = (reply: string): GoalCheck | null => {
    const json = reply.match(/\{[\s\S]*\}/)?.[0];
    if (json === undefined) return null;
    try {
        const parsed = JSON.parse(json) as { verdict?: unknown; reason?: unknown };
        const verdict = String(parsed.verdict ?? "")
            .toLowerCase()
            .replace(/[\s-]+/g, "_");
        if (!(VERDICTS as readonly string[]).includes(verdict)) return null;
        const reason = typeof parsed.reason === "string" ? parsed.reason.trim() : "";
        return { verdict: verdict as GoalVerdict, reason: reason || "(no reason given)" };
    } catch {
        return null;
    }
};

export interface JudgeInput {
    readonly provider: Provider;
    readonly config: Config;
    readonly activeModel: string;
    readonly condition: string;
    readonly history: readonly Message[];
    readonly sessionId: string;
    readonly projectId: string;
    readonly signal: AbortSignal;
}

// Null when the call fails or the reply holds no verdict.
export const judgeGoal = async (input: JudgeInput): Promise<GoalCheck | null> => {
    const target = resolveInternalCall({
        config: input.config,
        kind: "goal",
        activeProvider: input.provider,
        activeModel: input.activeModel,
    });
    let reply = "";
    try {
        for await (const evt of target.provider.stream({
            model: target.model,
            messages: [
                { role: "system", content: JUDGE_SYSTEM },
                { role: "user", content: judgeMessage(input.condition, input.history) },
            ],
            maxTokens: 1024,
            temperature: 0,
            stream: false,
            signal: input.signal,
            providerOptions: target.providerOptions,
        })) {
            if (evt.type === "text.delta") reply += evt.text;
            else if (evt.type === "usage") {
                await appendUsageRecord({
                    sessionId: input.sessionId,
                    projectId: input.projectId,
                    provider: target.provider.id,
                    model: target.model,
                    inputTokens: evt.usage.inputTokens,
                    outputTokens: evt.usage.outputTokens,
                    ...(evt.usage.cacheReadTokens !== undefined
                        ? { cacheReadTokens: evt.usage.cacheReadTokens }
                        : {}),
                    ...(evt.usage.cacheCreationTokens !== undefined
                        ? { cacheCreationTokens: evt.usage.cacheCreationTokens }
                        : {}),
                    ...(evt.usage.costUsd !== undefined ? { costUsd: evt.usage.costUsd } : {}),
                    callKind: "goal",
                }).catch(() => {});
            } else if (evt.type === "stop" && evt.reason === "error") return null;
        }
    } catch {
        return null;
    }
    return parseVerdict(reply);
};

// What the chain does after a check, and the line the transcript shows.
export type GoalUpdateStatus = GoalVerdict | "stalled" | "check_failed";

export interface GoalOutcome {
    readonly status: GoalUpdateStatus;
    readonly reason: string;
    // Keep the chain going (not met) — the caller turns end_turn into continue.
    readonly continueChain: boolean;
    // What to tell the model before it continues; the caller adds and records it.
    readonly note?: string;
}

// The decision after a check, given the goal's bookkeeping. Pure apart from
// mutating the goal and history, so the turn loop's side stays small.
export const applyGoalCheck = (
    state: SessionState,
    check: GoalCheck | null,
    now = Date.now(),
): GoalOutcome => {
    const goal = state.goal!;
    goal.checks += 1;
    if (check === null) {
        return {
            status: "check_failed",
            reason: "the goal check gave no answer; the goal stays set — send a message to continue",
            continueChain: false,
        };
    }
    goal.lastReason = check.reason;
    if (check.verdict === "not_met") {
        return {
            status: "not_met",
            reason: check.reason,
            continueChain: true,
            note: notMetNote(goal.condition, check.reason),
        };
    }
    state.lastGoal = {
        condition: goal.condition,
        outcome: check.verdict,
        durationMs: now - goal.setAt,
        checks: goal.checks,
        reason: check.reason,
    };
    state.goal = undefined;
    return { status: check.verdict, reason: check.reason, continueChain: false };
};

// Counted before a check: false means the chain stops without one.
export const recordIdleCheck = (goal: GoalState): boolean => {
    goal.idleChecks = goal.workSinceCheck === 0 ? goal.idleChecks + 1 : 0;
    goal.workSinceCheck = 0;
    if (goal.idleChecks < MAX_IDLE_CHECKS) return true;
    goal.paused = true;
    return false;
};

export const STALLED_REASON = `no tool calls in the last ${MAX_IDLE_CHECKS} checks; the goal stays set and checks resume after your next message`;

export const formatGoalAge = (ms: number): string => {
    const minutes = Math.floor(ms / 60_000);
    if (minutes < 1) return "<1m";
    if (minutes < 60) return `${minutes}m`;
    return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
};

export const goalStatusText = (state: SessionState, now = Date.now()): string => {
    const goal = state.goal;
    if (goal !== undefined) {
        const lines = [
            `Goal${goal.paused ? " (paused)" : ""}: ${goal.condition}`,
            `Running ${formatGoalAge(now - goal.setAt)} · ${goal.checks} check${goal.checks === 1 ? "" : "s"}`,
        ];
        if (goal.lastReason !== undefined) lines.push(`Last check: ${goal.lastReason}`);
        return lines.join("\n");
    }
    const last = state.lastGoal;
    if (last === undefined) return "No goal set. /goal <condition> sets one.";
    return [
        `No goal set. The last one was ${last.outcome === "met" ? "met" : "judged impossible"}: ${last.condition}`,
        `Took ${formatGoalAge(last.durationMs)} · ${last.checks} check${last.checks === 1 ? "" : "s"} · ${last.reason}`,
    ].join("\n");
};
