import type { ReasoningEffort } from "../config/index.ts";
import type { Message } from "../providers/index.ts";

export const BUILTIN_KINDS = ["explore", "general", "verification", "fork"] as const;

export type BuiltinKind = (typeof BUILTIN_KINDS)[number];

// Custom agents come from user-authored markdown, so the kind is an open
// string; every entry point validates it against the live catalogue.
export type SubagentKind = string;

export type AgentSource = "builtin" | "project" | "user" | "claude-project" | "claude-user";

export type ExploreThoroughness = "quick" | "medium" | "very_thorough";

export interface ExploreOptions {
    readonly thoroughness?: ExploreThoroughness;
}

export interface SubagentSpec {
    readonly kind: SubagentKind;
    readonly prompt: string;
    readonly options?: ExploreOptions;
    // Turn budget chosen by the caller; beats the agent's own and the config default.
    readonly maxTurns?: number;
    // fork only: the parent conversation the fork starts from. Deep-copied
    // during resolution so the fork's shapers can never write back into it.
    readonly seedHistory?: readonly Message[];
    // fork only: what the parent's last request sent. The fork repeats it
    // byte for byte, so its first request reads the parent's prompt cache.
    readonly forkBase?: ForkBase;
}

export interface ForkBase {
    // One entry per system block, as sent: the cache compares blocks, not text.
    readonly systemPrompt: readonly string[];
    // In the order they were sent.
    readonly tools: readonly string[];
    readonly model: string;
    readonly effort?: ReasoningEffort;
}

export interface SubagentResult {
    readonly summary: string;
    readonly transcriptPath: string;
    readonly turnCount: number;
}

export class SubagentError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SubagentError";
    }
}
