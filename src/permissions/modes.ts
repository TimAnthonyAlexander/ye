import type { PermissionMode } from "../config/index.ts";
import { PLAN_MODE_BLOCKED } from "./messages.ts";
import type { Decision, ToolCall } from "./types.ts";

// Tools allowed in PLAN mode. Data, not code branches.
// Skill is included because invoking it is a read-only metadata load (the body
// markdown is injected into context); any side-effecting tool the skill body
// asks the model to call still goes through this same evaluator and gets
// blocked if it isn't on the list.
export const PLAN_ALLOWED: readonly string[] = [
    "Read",
    "Glob",
    "Grep",
    "AskUserQuestion",
    "WebFetch",
    "WebSearch",
    "ExitPlanMode",
    "Skill",
    // LSP navigation queries the language server and never executes a shell
    // command, so it is safe while planning. Diagnostics is deliberately absent:
    // it runs an arbitrary user-configured command, a different risk class.
    "Definition",
    "References",
    "SymbolSearch",
    // Reads Ye's own session transcripts and nothing else.
    "SessionSearch",
];

// An MCP tool its server marks read-only (readOnlyHint) is allowed while
// planning too: reading a ticket or a doc is planning work.
export const planAllows = (name: string, isReadOnly: boolean): boolean =>
    PLAN_ALLOWED.includes(name) || (isReadOnly && name.startsWith("mcp__"));

// NORMAL is opt-in: Shift+Tab reaches it only when the config starts sessions
// in it. AUTO still asks before risky shell commands (heuristics.ts).
export const modeCycle = (defaultMode: PermissionMode): readonly PermissionMode[] =>
    defaultMode === "NORMAL" ? ["NORMAL", "AUTO", "PLAN"] : ["AUTO", "PLAN"];

export const nextMode = (current: PermissionMode, defaultMode: PermissionMode): PermissionMode => {
    const cycle = modeCycle(defaultMode);
    return cycle[(cycle.indexOf(current) + 1) % cycle.length] ?? "AUTO";
};

// The mode an accepted plan switches into.
export const planExitMode = (defaultMode: PermissionMode | undefined): PermissionMode =>
    defaultMode === "NORMAL" ? "NORMAL" : "AUTO";

interface ModeContext {
    readonly mode: PermissionMode;
    readonly toolCall: ToolCall;
    readonly isReadOnly: boolean;
}

export const applyModeDefault = (ctx: ModeContext): Decision => {
    switch (ctx.mode) {
        case "AUTO":
            return { kind: "allow" };
        case "NORMAL":
            return ctx.isReadOnly ? { kind: "allow" } : { kind: "prompt" };
        case "PLAN":
            return planAllows(ctx.toolCall.name, ctx.isReadOnly)
                ? { kind: "allow" }
                : { kind: "deny", message: PLAN_MODE_BLOCKED };
    }
};
