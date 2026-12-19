import type { Config } from "../config/index.ts";
import type { Message, Provider, ToolDefinition } from "../providers/index.ts";
import type { ForkBase } from "../subagents/types.ts";

export type ToolResult<T = unknown> =
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: string };

export interface TodoItem {
    readonly content: string;
    readonly status: "pending" | "in_progress" | "completed";
}

// The last Read result shown for a file's current content, so an identical
// Read can point back at it instead of repeating it.
export interface ReadShown {
    readonly offset: number;
    readonly limit: number;
    readonly result: string;
}

// What the model last saw of a file, from Read, Edit, Write or a formatter.
// Edit/Write compare the live file against the hash to detect drift, and the
// start of each turn diffs a changed file against the content.
export interface ReadEntry {
    readonly hash: string;
    // Absent for files over 1M chars and for @-mentioned files.
    readonly content?: string;
    readonly mtimeMs?: number;
    readonly size?: number;
    readonly shown?: ReadShown;
}

// Turn-local mutable state shared with tools. The pipeline owns this object
// and resets it each turn. Tools mutate via the field, not by reassigning.
export interface TurnState {
    readFiles: Map<string, ReadEntry>;
    todos: TodoItem[];
}

// Tools that spawn subagents (currently: Task) need access to the parent's
// provider, config, project info, and session id. Set by the pipeline only on
// the parent's tool calls — subagents see this as undefined (recursion guard).
export interface SubagentToolContext {
    readonly projectId: string;
    readonly projectRoot: string;
    readonly parentSessionId: string;
    readonly contextWindow: number;
    readonly provider: Provider;
    readonly config: Config;
    // The parent's live in-memory history, for kind="fork". Replaying the
    // transcript from disk instead would miss the current turn and any shaping
    // already applied this session.
    readonly parentHistory: readonly Message[];
    // What the parent's last model request sent, which a fork repeats so it
    // reads the parent's prompt cache. Absent before the first request.
    readonly parentRequest?: ForkBase;
}

export interface ToolQuestion {
    readonly question: string;
    readonly options: readonly { readonly label: string; readonly description?: string }[];
}

export interface ToolContext {
    readonly cwd: string;
    readonly signal: AbortSignal;
    readonly sessionId: string;
    readonly projectId: string;
    // Index of the current turn within the session, 0-based. State-modifying
    // tools (Edit, Write) use it to scope file-history checkpoints so /rewind
    // can undo a turn's mutations.
    readonly turnIndex: number;
    readonly turnState: TurnState;
    // The conversation so far. Read checks that an earlier result is still in
    // it, since shapers replace old results, before pointing back at it.
    readonly history?: readonly Message[];
    // Active provider + config for the current turn. Tools that need to make
    // their own LLM calls (WebFetch's summariser) or read tool-scoped config
    // (WebFetch/WebSearch domain lists) read these. Set by the pipeline on
    // every tool invocation, including subagent ones.
    readonly provider: Provider;
    readonly config: Config;
    readonly activeModel: string;
    // True for `-p` runs. A monitor whose deadline outlives the run would hang it.
    readonly headless: boolean;
    readonly subagentContext?: SubagentToolContext;
    // Optional liveness hook. Tools that wrap a long-running sub-process (e.g.
    // Task) push a current snapshot of recent action lines here; the pipeline
    // re-emits them as tool.progress events for the UI.
    readonly emitProgress?: (lines: readonly string[]) => void;
    // Puts a question to the user mid-call and resolves with the chosen label.
    // Absent where nobody can answer (headless, subagents,
    // denyInsteadOfPrompting) and on calls that run in parallel.
    readonly ask?: (question: ToolQuestion) => Promise<string>;
    log(msg: string): void;
}

export interface ToolAnnotations {
    readonly readOnlyHint?: boolean;
    readonly destructive?: boolean;
}

export interface Tool<Args = unknown, Out = unknown> {
    readonly name: string;
    readonly description: string;
    readonly schema: object;
    readonly annotations: ToolAnnotations;
    // false for a schema Ye did not write (MCP), which OpenAI's strict mode
    // would reject or rewrite.
    readonly strict?: false;
    execute(args: Args, ctx: ToolContext): Promise<ToolResult<Out>>;
}

export const toToolDefinition = (tool: Tool): ToolDefinition => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.schema,
    ...(tool.strict === false ? { strict: false } : {}),
});
