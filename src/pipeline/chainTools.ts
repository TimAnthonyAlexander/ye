import type { Config } from "../config/index.ts";
import type { Provider, ToolDefinition } from "../providers/index.ts";
import { getSkillScope } from "../skills/scope.ts";
import { assembleToolPool, narrowAllowedTools } from "../tools/pool.ts";
import type { SessionState } from "./state.ts";
import { usesSmallPrompt } from "./systemPrompt.ts";

// The tools a turn's request carries. They open the prompt cache's prefix, so
// a side request on the same conversation must send exactly these.
export const chainTools = (
    state: SessionState,
    config: Config,
    provider: Provider,
    model: string,
): readonly ToolDefinition[] => {
    const scope = getSkillScope(state.sessionId);
    const allowedTools = narrowAllowedTools(state.allowedTools, scope?.allowedTools);
    return assembleToolPool({
        mode: state.mode,
        rules: [...(config.permissions?.rules ?? []), ...state.sessionRules],
        webSearchAvailable:
            provider.capabilities.serverSideWebSearch ||
            (config.webTools?.searchFallback ?? "duckduckgo") !== "off",
        headless: state.headless,
        omitMcp: usesSmallPrompt({
            providerId: provider.id,
            model,
            contextWindow: state.contextWindow,
        }),
        ...(allowedTools ? { allowedTools } : {}),
        ...(scope?.disallowedTools ? { disallowedTools: scope.disallowedTools } : {}),
    });
};
