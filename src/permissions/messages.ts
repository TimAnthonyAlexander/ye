// Single source of truth for denial messages. No other file in Ye should
// emit a denial string inline. Add new constants here when new denial reasons
// are introduced. The text is stable so the model can pattern-match across turns.

export const USER_DENIED = "User denied this action.";

export const PLAN_MODE_BLOCKED =
    "Tool blocked: PLAN mode allows Read, Glob, Grep, AskUserQuestion, WebFetch, WebSearch, Skill, ExitPlanMode only. " +
    "Either call ExitPlanMode with a proposed plan, or stop and ask the user " +
    "to switch modes via Shift+Tab.";

// A call that would have raised a permission prompt where none can be answered.
// It must not read as the user's decision: nobody was asked, and the model
// should change approach (or ask in its reply) rather than retry the same call.
export type PromptUnavailableReason = "config" | "headless" | "subagent";

export const promptUnavailableDenial = (reason: PromptUnavailableReason): string => {
    const why =
        reason === "config"
            ? "permission prompts are turned off (permissions.denyInsteadOfPrompting)"
            : reason === "headless"
              ? "this is a non-interactive (-p) run with no one to answer a permission prompt"
              : "subagents cannot raise permission prompts";
    return (
        `Denied without asking: this call needs permission, and ${why}. ` +
        "The user did not see or refuse it. Do not retry it as is; use an action an allow rule " +
        "already covers, or say in your reply what you need permission for."
    );
};
