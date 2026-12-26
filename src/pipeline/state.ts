import type { PermissionMode, PermissionRule, ReasoningEffort } from "../config/index.ts";
import type { MemoryEntry } from "../memory/memoryIndex.ts";
import type { Message } from "../providers/index.ts";
import type { TurnState } from "../tools/index.ts";
import type { GitInfo } from "./gitStatus.ts";
import type { TokenMeter } from "./shapers/tokens.ts";
import type { ForkBase } from "../subagents/types.ts";
import type { FinishedGoal, GoalState } from "./goal.ts";

export interface DenialTrail {
    readonly tool: string;
    readonly count: number;
}

// Structurally compatible with MemoryFile from src/memory/select.ts.
// Defined here (not imported) to avoid a select.ts → pipeline → select.ts cycle.
export interface SelectedMemoryEntry {
    readonly path: string;
    readonly title: string;
    readonly content: string;
}

// One-shot per-turn flags for each shaper that mutates state.history. Set on
// "applied", reset at turn start. Generalizes the original compactedThisTurn
// flag (which is dual-written by autoCompact for one release).
export interface ShapingFlags {
    snip: boolean;
    microcompact: boolean;
    contextCollapse: boolean;
    autoCompact: boolean;
}

export interface SessionState {
    // A session can be replaced by /clear or /resume. Keep this in sync with
    // the SessionHandle so usage writers and UI readers address the same chat.
    sessionId: string;
    readonly projectId: string;
    readonly projectRoot: string;
    mode: PermissionMode;
    contextWindow: number;
    // How far the chars/4 token guess is off for this model, measured on the
    // last request. Unset before one, and after a model switch.
    tokenMeter?: TokenMeter;
    history: Message[];
    sessionRules: PermissionRule[];
    denialTrail: DenialTrail | null;
    compactedThisTurn: boolean;
    // Set the moment a plan is approved (ExitPlanMode flips PLAN → NORMAL). Read
    // at the next turn's stop check: if that turn is text-only, the model is
    // stalling ("ready when you are") instead of executing the just-approved
    // plan — nudge it to start and keep looping. Cleared after that one turn so
    // the nudge fires at most once. Optional: only the interactive loop enters
    // PLAN mode, so subagent/headless states leave it undefined.
    planJustAccepted?: boolean;
    shapingFlags: ShapingFlags;
    // Session-monotonic turn counter, incremented at the top of every runTurn.
    // Distinct from queryLoop's per-prompt turnIndex (which resets each user
    // message). Used as the checkpoint id for state-modifying tools so file
    // snapshots from different user prompts don't collide.
    globalTurnIndex: number;
    // Per-session model override. When undefined, runTurn falls back to
    // config.defaultModel.model. /model and /provider mutate this; provider
    // switches also clear it (the new provider gets its registry default).
    activeModel?: string;
    // Sticky routing state, keyed by model id. When config.defaultModel.routing
    // is "sticky", turn.ts captures the upstream provider from the first usage
    // event for a given model and pins subsequent requests for that model to
    // the same upstream. /model and /provider switches clear this entirely.
    pinnedUpstream?: Readonly<Record<string, string>>;
    // The memory files picked for the session's first message, in the system
    // prompt. null = not picked yet; a subagent has [] and never picks.
    selectedMemory: readonly SelectedMemoryEntry[] | null;
    // The memory list as it stood at that pick. Kept for the whole session: it
    // is part of the system prompt, and a change would drop the prompt cache.
    memoryIndex?: readonly MemoryEntry[];
    // Persistent across user prompts within a session: Read/Edit/Write hash
    // tracking and TodoWrite list. Confusingly named "turnState" for backwards
    // compatibility with how tools consume it via ToolContext, but the lifetime
    // is the whole session — Edit-after-prior-prompt-Read works as long as the
    // file hasn't drifted on disk. Edit/Write re-hash the file before writing
    // to catch external modification.
    turnState: TurnState;
    // Subagent fields. Set only when this state belongs to a subagent run.
    // The pipeline reads them to narrow the tool pool and override the system prompt.
    headless: boolean;
    parentSessionId?: string;
    allowedTools?: readonly string[];
    // A list is sent as one system block per entry (a fork repeating its parent's).
    systemPromptOverride?: string | readonly string[];
    // A custom agent's frontmatter `effort`, beating defaultModel.effort for that
    // agent's calls only.
    effortOverride?: ReasoningEffort;
    // `/effort max`, which applies to this session only and beats the saved
    // defaultModel.effort.
    sessionEffort?: ReasoningEffort;
    // Raised by `ultrathink` in the prompt that started the running chain.
    // Raises the level for that chain and never lowers it.
    promptEffort?: ReasoningEffort;
    // What the last model request sent (system prompt, tool names, model,
    // effort), main chain only: a fork repeats it to read this prompt cache.
    lastRequest?: ForkBase;
    // The active /goal, checked each time the main chain would stop, and the
    // last one that ended (met or impossible), for `/goal` status.
    goal?: GoalState;
    lastGoal?: FinishedGoal;
    // The output style's name (config.outputStyle, changed by /output-style).
    // Main chat only: subagents run on systemPromptOverride.
    outputStyle?: string;
    // Append the notes hierarchy to systemPromptOverride. Custom agents only;
    // their `omitClaudeMd` clears it.
    includeNotes?: boolean;
    // Hash of the last git status shown to the model; an unchanged status is not
    // shown again. undefined = none shown in the conversation the model has.
    lastGitStatusHash?: string;
    // Hash of each file as last written to the session as a files.seen event,
    // so a turn appends only what changed in turnState.readFiles.
    savedSeenFiles?: Map<string, string>;
    // Branch and dirty flag from the same per-turn status read, for the status
    // bar. undefined outside a repository or with gitStatus disabled.
    gitInfo?: GitInfo;
    // Set when the ghost-wait nudge fires in a prompt's chain. Cleared at the
    // start of each new queryLoop so it fires at most once per user message,
    // across verify continuations and its own re-triggers.
    ghostWaitFiredThisPrompt: boolean;
    // Consecutive replies cut off at the output limit; caps the auto-continue.
    outputCutoffsInARow?: number;
    // When the nudge fired this prompt, queryLoop sets this to buffer the very
    // next turn's events. After that turn completes, if it was a trivial ack
    // the events are suppressed and the user sees nothing. Cleared at the
    // start of each new queryLoop.
    ghostWaitSuppressNext: boolean;
}

export const newTurnState = (): TurnState => ({
    readFiles: new Map(),
    todos: [],
});

export const newShapingFlags = (): ShapingFlags => ({
    snip: false,
    microcompact: false,
    contextCollapse: false,
    autoCompact: false,
});

export const resetShapingFlags = (state: SessionState): void => {
    state.shapingFlags.snip = false;
    state.shapingFlags.microcompact = false;
    state.shapingFlags.contextCollapse = false;
    state.shapingFlags.autoCompact = false;
};

// What /clear forgets: everything the model learned in the old conversation,
// including which files it has read, or it could edit files it never saw.
export const resetConversation = (state: SessionState): void => {
    state.history = [];
    state.tokenMeter = undefined;
    state.turnState = newTurnState();
    // The new transcript has recorded no files and shown no git status yet.
    state.savedSeenFiles = new Map();
    state.lastGitStatusHash = undefined;
    // A new conversation picks the memory its own first prompt needs.
    state.selectedMemory = null;
    state.memoryIndex = undefined;
    state.sessionRules = [];
    state.denialTrail = null;
    state.compactedThisTurn = false;
    state.ghostWaitFiredThisPrompt = false;
    state.sessionEffort = undefined;
    state.goal = undefined;
    state.lastGoal = undefined;
    resetShapingFlags(state);
};

export const resetDenialTrail = (state: SessionState): void => {
    state.denialTrail = null;
};

export const recordDenial = (state: SessionState, tool: string): void => {
    if (state.denialTrail && state.denialTrail.tool === tool) {
        state.denialTrail = { tool, count: state.denialTrail.count + 1 };
    } else {
        state.denialTrail = { tool, count: 1 };
    }
};
