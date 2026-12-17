import type { PermissionMode, PermissionRule } from "../config/index.ts";
import { isMcpToolName } from "../mcp/tools.ts";
import { isBlanketDeny, planAllows, toolNameMatches } from "../permissions/index.ts";
import type { ToolDefinition } from "../providers/index.ts";
import { listTools } from "./registry.ts";
import { toToolDefinition, type Tool } from "./types.ts";

export interface PoolContext {
    readonly mode: PermissionMode;
    readonly rules: readonly PermissionRule[];
    // When set, the pool is hard-restricted to this list of tool names.
    // Used by subagents to narrow their tool surface (and as the recursion guard:
    // since Task is never in a subagent's allowedTools, recursion is structural).
    readonly allowedTools?: readonly string[];
    // Subtractive counterpart of allowedTools: removes names from whatever the
    // pool would otherwise be. Applied after the allowlist so it can only ever
    // shrink the result.
    readonly disallowedTools?: readonly string[];
    // WebSearch is only useful when the active provider has server-side search
    // OR a fallback (DuckDuckGo) is configured. The pool drops it otherwise so
    // the model never tries to call an unavailable tool.
    readonly webSearchAvailable?: boolean;
    // When true, drop interactive-only tools (AskUserQuestion, EnterPlanMode).
    // Headless has no user to answer questions.
    readonly headless?: boolean;
    // Small-prompt runs (local providers, small windows): MCP schemas often
    // outweigh the whole built-in set, so they are left out.
    readonly omitMcp?: boolean;
}

// Combine two allowlists into one. Every caller-supplied allowlist is a
// narrowing claim, never a grant, so overlapping lists intersect — a skill can
// never hand back a tool the surrounding scope (subagent, mode) already took away.
export const narrowAllowedTools = (
    a: readonly string[] | undefined,
    b: readonly string[] | undefined,
): readonly string[] | undefined => {
    if (a === undefined) return b;
    if (b === undefined) return a;
    return a.filter((name) => b.includes(name));
};

// Single seam where the tool list shown to the model is assembled.
// Order: base → allowedTools narrowing → disallowedTools subtraction →
// mode-filter (PLAN allowlist) → blanket-deny pre-filter → dedup.
// MCP tools arrive through listTools() and take the same path.
export const assembleToolPool = (ctx: PoolContext): readonly ToolDefinition[] => {
    const base: readonly Tool[] =
        ctx.omitMcp === true ? listTools().filter((t) => !isMcpToolName(t.name)) : listTools();

    const narrowed = ctx.allowedTools
        ? base.filter((t) => ctx.allowedTools!.includes(t.name))
        : base;

    const allowed = ctx.disallowedTools
        ? narrowed.filter((t) => !ctx.disallowedTools!.includes(t.name))
        : narrowed;

    // PLAN narrows to the allowlist; NORMAL/AUTO drop ExitPlanMode (it's PLAN-only —
    // calling it from NORMAL/AUTO can't be a no-op because the prompt fires on any
    // mode mismatch with the target). EnterPlanMode stays visible in NORMAL/AUTO so
    // the model can request a switch into PLAN.
    const modeFiltered =
        ctx.mode === "PLAN"
            ? allowed.filter((t) => planAllows(t.name, t.annotations.readOnlyHint === true))
            : allowed.filter((t) => t.name !== "ExitPlanMode");

    const blanketDenied = ctx.rules.filter(isBlanketDeny).map((rule) => rule.tool);
    const ruleFiltered = modeFiltered.filter(
        (t) => !blanketDenied.some((denied) => toolNameMatches(denied, t.name)),
    );

    const capabilityFiltered =
        ctx.webSearchAvailable === false
            ? ruleFiltered.filter((t) => t.name !== "WebSearch")
            : ruleFiltered;

    const headlessFiltered =
        ctx.headless === true
            ? capabilityFiltered.filter(
                  (t) => t.name !== "AskUserQuestion" && t.name !== "EnterPlanMode",
              )
            : capabilityFiltered;

    const seen = new Set<string>();
    const deduped: Tool[] = [];
    for (const t of headlessFiltered) {
        if (seen.has(t.name)) continue;
        seen.add(t.name);
        deduped.push(t);
    }

    return deduped.map(toToolDefinition);
};
