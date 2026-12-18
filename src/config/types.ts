export type ProviderId = "openrouter" | (string & {});

export type OpenRouterProviderSlug =
    | "DeepSeek"
    | "GMICloud"
    | "AtlasCloud"
    | "Venice"
    | "SiliconFlow"
    | "Parasail";

export type PermissionMode = "AUTO" | "NORMAL" | "PLAN";

export interface ProviderConfig {
    readonly baseUrl: string;
    readonly apiKeyEnv: string;
    // Optional fallback when the env var named in apiKeyEnv is unset. Written by
    // the in-app key prompt; env var still wins when both are present.
    readonly apiKey?: string;
}

export type ProviderSort = "price" | "throughput" | "latency";

// User-facing routing strategy for the OpenRouter route. Maps to
// providerSort / providerOrder at request time:
//   cheapest → providerSort: "price"
//   fastest  → providerSort: "throughput"
//   latency  → providerSort: "latency"
//   sticky   → pins to the upstream that served the first turn of the session;
//              caught and remembered from the SSE chunk-level `provider` field.
export type RoutingStrategy = "cheapest" | "fastest" | "latency" | "sticky";

// Reasoning effort for the main chain. Claude (anthropic, dario) sends it as
// `output_config.effort`, defaulting to "high" when unset; OpenAI native sends
// it as `reasoning.effort`, defaulting per model size. Each adapter clamps it to
// the levels the model accepts. OpenRouter keeps its per-model policy.
export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelSetting {
    readonly provider: ProviderId;
    readonly model: string;
    readonly providerOrder?: readonly string[];
    readonly allowFallbacks?: boolean;
    // OpenRouter only: sort candidate sub-providers when no explicit order is
    // given. "price" picks cheapest first; "throughput" / "latency" pick fastest.
    // Advanced override — when set, takes precedence over `routing`.
    readonly providerSort?: ProviderSort;
    // OpenRouter only. Default "cheapest". User-facing routing strategy
    // adjusted via /routing. Ignored when `providerOrder` is explicitly set.
    readonly routing?: RoutingStrategy;
    readonly effort?: ReasoningEffort;
}

export interface CompactConfig {
    readonly threshold: number;
    // Idle compaction: once the interactive session has sat idle this long with
    // a context estimate at or above the floor, run the /compact summariser so
    // the next prompt does not pay for a cold cache on a huge prefix. 0 disables.
    readonly idleMinutes?: number;
    // Token floor for idle compaction, capped at the compaction trigger.
    readonly idleMinTokens?: number;
    // Default reply token budget the pipeline asks the model for. Phase 4's
    // Budget Reduction shaper may clamp this down on tight turns.
    readonly defaultMaxTokens?: number;
    // Floor below which Budget Reduction gives up — a too-cramped reply ceiling
    // is worse than letting the next (prompt-shrinking) shaper run.
    readonly minReplyTokens?: number;
    // Snip shaper.
    readonly snipThreshold?: number;
    readonly snipFloor?: number;
    readonly snipProtectedTail?: number;
    readonly snipMaxPerTurn?: number;
    // Microcompact shaper.
    readonly microcompactThreshold?: number;
    readonly microcompactHotTail?: number;
    readonly microcompactMinBytes?: number;
    // Context Collapse shaper.
    readonly collapseThreshold?: number;
    readonly collapsePreserveRecent?: number;
}

export interface MaxTurnsConfig {
    readonly master: number;
    readonly subagent: number;
}

export interface RecoveryFallbackModel {
    readonly provider: ProviderId;
    readonly model: string;
}

export interface RecoveryConfig {
    // Max retries per turn for retryable provider errors (overloaded,
    // server, network, max_tokens_invalid). Excludes the streaming→batch
    // fallback, which is a single free retry, and prompt-too-long shaper
    // escalation, which counts each forced shaper as one retry. `rate_limit`
    // has its own independent budget (see rateLimit* below).
    readonly maxRetries?: number;
    // Initial backoff in ms; subsequent attempts double up to backoffMaxMs.
    readonly backoffBaseMs?: number;
    readonly backoffMaxMs?: number;
    // Rate-limit (HTTP 429) retries are tracked separately so a busy upstream
    // provider doesn't burn the general retry budget. Wait grows as
    // base * (2^n - 1), capped at max: 1s, 3s, 7s, 15s, 31s, 60s, ...
    readonly rateLimitMaxRetries?: number;
    readonly rateLimitBackoffBaseMs?: number;
    readonly rateLimitBackoffMaxMs?: number;
    // Fallback model used after the primary model exhausts retries. When the
    // provider differs, the recovery layer builds the fallback provider from
    // the same config.providers map.
    readonly fallbackModel?: RecoveryFallbackModel;
}

export interface PermissionRule {
    readonly effect: "allow" | "deny";
    readonly tool: string;
    readonly pattern?: string;
}

export interface PermissionsConfig {
    readonly defaultMode: PermissionMode;
    readonly rules: readonly PermissionRule[];
    // When true (default), deterministic Bash risk patterns gate dangerous
    // commands even under AUTO mode — "rm -rf /", "git push --force", etc.
    // are elevated to prompt. Disable to turn off all heuristic intervention.
    readonly heuristicGating?: boolean;
    // When true (default), "allow for the rest of this session" grants are
    // written to the session JSONL and restored when the session is resumed.
    readonly persistSessionRules?: boolean;
    // When true, a call that would raise a permission prompt is denied instead,
    // with a result telling the model why. Headless runs and subagents behave
    // this way regardless — nobody is there to answer.
    readonly denyInsteadOfPrompting?: boolean;
}

export type WebSearchFallback = "duckduckgo" | "off";
export type WebSearchBrowser = "auto" | "off";

export interface WebToolsConfig {
    readonly cacheTtlMs?: number;
    readonly maxFetchBytes?: number;
    readonly maxContentChars?: number;
    readonly allowedDomains?: readonly string[];
    readonly blockedDomains?: readonly string[];
    // When unset, WebFetch's summariser uses the active provider's active model.
    readonly summarizeModel?: string;
    readonly searchFallback?: WebSearchFallback;
    readonly browser?: WebSearchBrowser;
    // Forces the headless-browser binary instead of discovering one.
    readonly browserPath?: string;
}

export interface GitStatusConfig {
    readonly enabled: boolean;
    readonly maxLines: number;
}

export interface FormatConfig {
    readonly enabled?: boolean;
    // Keyed by file-extension glob ("*.ts"); the value is a shell command
    // template where $FILE is substituted with the path being formatted.
    readonly formatters?: Readonly<Record<string, string>>;
}

export interface VerifyConfig {
    readonly enabled?: boolean;
    readonly lint?: string;
    readonly test?: string;
    readonly typecheck?: string;
    readonly timeoutMs?: number;
}

export interface BudgetConfig {
    readonly maxUsd?: number;
}

export interface SuggestionsConfig {
    readonly enabled?: boolean;
}

export interface VoiceConfig {
    // Hold Space to dictate. Set by /voice once a model is installed.
    readonly enabled?: boolean;
    // A model id from src/voice/catalogue.ts.
    readonly model?: string;
    // /voice-always: listen all the time for a wake phrase, then send what is
    // said after it. Needs a model that streams.
    readonly always?: boolean;
    // Comma-separated. Default "hey clanker".
    readonly wakePhrases?: string;
    // Comma-separated: how the recognizer heard the wake phrase in your voice,
    // kept by /voice-always train. Each also stands in for a wake phrase at the
    // start of a cancel, clear or talk phrase.
    readonly wakeAliases?: string;
    // Comma-separated phrases that end a message early and send it. Unset: none.
    readonly stopPhrases?: string;
    // Comma-separated phrases that, said on their own, stop the running turn
    // like Ctrl+C. Unset: each wake phrase followed by stop, stop please or cancel.
    readonly cancelPhrases?: string;
    // Comma-separated phrases that, said on their own, run /clear. Unset: each
    // wake phrase followed by clear the chat, clear chat or new chat.
    readonly clearPhrases?: string;
    // Read the final reply aloud after a message started with a talk phrase.
    // Set by /voice-always speech once the speech model is installed.
    readonly speech?: boolean;
    // Read the reply to every hands-free message aloud, not only after a talk
    // phrase. Set by the SpokenRepliesAlways tool. Default false.
    readonly speakReplies?: boolean;
    // Comma-separated wake phrases that also ask for a spoken reply. Unset:
    // each wake phrase followed by talk to me.
    readonly talkPhrases?: string;
    // Comma-separated `heard=meant` pairs applied to every transcript of more
    // than one word. Unset: yay=Ye.
    readonly replacements?: string;
    // Silence after which the message is sent. Default 2.2.
    readonly silenceSeconds?: number;
    // A sound when the wake phrase is heard. Default true.
    readonly wakeSound?: boolean;
}

export interface UiConfig {
    // On dario / dario-openai, label the session cost `≈$… API` (true, the
    // default) or hide it (false). Metered providers always show plain `$…`.
    readonly showApiEquivalentCost?: boolean;
    // Paint the whole UI black with gray panels (true, the default). Truecolor
    // terminals only; elsewhere Ye draws on the terminal's own background.
    readonly blackBackground?: boolean;
    // Keep the computer from sleeping while Ye works (true, the default).
    readonly keepAwake?: boolean;
}

export interface LspServerConfig {
    readonly command: string;
    readonly args?: readonly string[];
}

export interface LspConfig {
    readonly enabled?: boolean;
    // Gates whether Ye may OFFER to install a missing language server. Unset
    // means offering is allowed; nothing ever installs without an explicit yes.
    readonly autoInstall?: boolean;
    // Keyed by language id, e.g. "typescript".
    readonly servers?: Readonly<Record<string, LspServerConfig>>;
}

export interface HookEntry {
    readonly type: "command";
    readonly command: string;
    readonly timeout?: number;
    readonly onFailure?: "continue" | "block";
}

export interface MatcherGroup {
    readonly matcher?: string;
    readonly hooks: readonly HookEntry[];
}

export interface HooksConfig {
    readonly PreToolUse?: readonly MatcherGroup[];
    readonly PostToolUse?: readonly MatcherGroup[];
    readonly UserPromptSubmit?: readonly MatcherGroup[];
    readonly Stop?: readonly MatcherGroup[];
    readonly SubagentStop?: readonly MatcherGroup[];
    readonly PreCompact?: readonly MatcherGroup[];
    readonly SessionStart?: readonly MatcherGroup[];
}

export interface Config {
    readonly defaultProvider: ProviderId;
    readonly providers: Readonly<Record<string, ProviderConfig>>;
    readonly defaultModel: ModelSetting;
    readonly compact?: CompactConfig;
    readonly maxTurns?: MaxTurnsConfig;
    readonly permissions?: PermissionsConfig;
    readonly webTools?: WebToolsConfig;
    readonly recovery?: RecoveryConfig;
    readonly gitStatus?: GitStatusConfig;
    readonly hooks?: HooksConfig;
    readonly format?: FormatConfig;
    readonly verify?: VerifyConfig;
    readonly budget?: BudgetConfig;
    readonly suggestions?: SuggestionsConfig;
    readonly ui?: UiConfig;
    readonly voice?: VoiceConfig;
    readonly lsp?: LspConfig;
    // Kill switch for runtime detection of verify / format / lsp settings
    // (src/config/detect.ts). Default true. Nothing detected is ever persisted.
    readonly autoDetect?: boolean;
    // Claude Code's `mcpServers` shape. Validated per server by src/mcp/config.ts
    // when the servers start, so one bad entry skips that server instead of
    // failing the whole config; carried here only so saveConfig keeps it.
    readonly mcpServers?: Readonly<Record<string, unknown>>;
    // Name of the output style for the main chat (src/outputStyles/). Unset is
    // the default style.
    readonly outputStyle?: string;
}
