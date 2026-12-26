import type { Config, PermissionMode, PermissionRule, ReasoningEffort } from "../config/index.ts";
import type { ConfigEdit } from "../config/edit.ts";
import type { ConfigRow } from "../config/registry.ts";
import type { ManualCompactResult } from "../pipeline/shapers/manualCompact.ts";
import type { Message } from "../providers/index.ts";
import type { UsageCallKind } from "../storage/usage.ts";

export type SlashCommandResult =
    | { readonly kind: "ok" }
    | { readonly kind: "error"; readonly message: string };

export interface PickerOption {
    readonly id: string;
    readonly label: string;
    readonly description?: string;
    // "header" rows render as dimmed section dividers, are skipped by arrow
    // navigation, can't be selected with Enter, and vanish from the filtered
    // view when the user types a query.
    readonly kind?: "item" | "header";
}

export interface PickerPayload {
    readonly title: string;
    readonly options: readonly PickerOption[];
    readonly initialId?: string;
}

// Output that arrives over time (an install log). Lines are coalesced into
// chat messages as they arrive; `close` flushes whatever is left.
export interface OutputSink {
    write(line: string): void;
    close(): void;
}

export interface SlashCommandContext {
    readonly cwd: string;
    readonly projectRoot: string;
    readonly projectId: string;
    readonly sessionId: string;
    readonly mode: PermissionMode;
    readonly providerId: string;
    readonly model: string;
    readonly config: Config;
    readonly contextWindow: number;
    setMode(next: PermissionMode): void;
    setProvider(next: string): Promise<void>;
    setModel(next: string): Promise<void>;
    clearChat(): Promise<void>;
    // Open the resume picker and (if a session is chosen) replay it. Returns
    // true when a session was loaded, false when the user cancelled or there
    // are no sessions available.
    resume(): Promise<boolean>;
    // Open the rewind picker for the active session. On selection, restores
    // file state to before the chosen user prompt and truncates conversation
    // history. Returns true when a rewind was applied.
    rewind(): Promise<boolean>;
    exitApp(): void;
    addSystemMessage(text: string): void;
    // Open a sink for a long-running command's output.
    streamOutput(): OutputSink;
    // Send a synthetic user prompt to the model without surfacing it in the
    // chat UI. Used by commands like /init that want to drive the agent loop
    // without polluting the visible transcript with internal instructions.
    sendHiddenPrompt(prompt: string): void;
    // Returns the most recent assistant text in the active session history,
    // or null if the conversation has no assistant text yet. Scans from the
    // tail and skips assistant turns that are tool-call-only (no text body).
    getLastAssistantText(): string | null;
    // Builds a context snapshot from the live session and pushes a panel into
    // the chat. Returns false when the session isn't ready (no state yet).
    showContextPanel(): Promise<boolean>;
    // Open the interactive picker. Resolves with the chosen option's `id`,
    // or `null` if the user dismissed (Esc).
    pick(payload: PickerPayload): Promise<string | null>;
    // Open the settings editor. Resolves with the edits the user wants kept,
    // or `null` when they discarded (Ctrl+C).
    editConfig(rows: readonly ConfigRow[]): Promise<readonly ConfigEdit[] | null>;
    // Merge edits into the raw config file and adopt them for this session.
    saveConfigEdits(edits: readonly ConfigEdit[]): Promise<void>;
    // Masked single-line input, for a secret that must not reach prompt
    // history. Null when the user pressed Esc.
    askSecret(title: string, description: string): Promise<string | null>;
    // Hands the terminal to a program that prints and reads on it (a sign-in),
    // the way Ctrl+G hands it to $EDITOR.
    suspendTty<T>(fn: () => T): T;
    // One line of plain text, starting from `initial`. Null when the user pressed Esc.
    askText(title: string, description: string, initial?: string): Promise<string | null>;
    // Rebuild the active provider from the current config, after its URL or
    // key changed. Resolves with its context window.
    reloadProvider(): Promise<number>;
    // Live conversation history and the permission rules granted during this
    // session (config rules live on `config`).
    getHistory(): readonly Message[];
    // The size of the next request, as the compaction trigger counts it.
    getUsedTokens(): number;
    getSessionRules(): readonly PermissionRule[];
    getBackgroundTaskCount(): number;
    // Summarize older history on demand. `focus` steers what the summary keeps;
    // empty string means no steer.
    compact(focus: string): Promise<ManualCompactResult>;
    // Ask a question the conversation never learns about: opens a panel that
    // shows the answer until it is closed. Nothing reaches the transcript,
    // history or the session file. Returns at once; errors show in the panel.
    askAside(question: string): void;
    // One call to the session's model with these messages and nothing of the
    // conversation; resolves with the reply's text. Rejects when the call fails.
    callModel(messages: readonly Message[], callKind: UsageCallKind): Promise<string>;
    // `/effort max`, held for this session only; undefined clears it.
    getSessionEffort(): ReasoningEffort | undefined;
    setSessionEffort(effort: ReasoningEffort | undefined): void;
    // The output style the next turn's system prompt uses; undefined is the default.
    getOutputStyle(): string | undefined;
    setOutputStyle(name: string | undefined): void;
    // /goal: set replaces any active goal; clear returns the condition it
    // removed, or null when none was set.
    setGoal(condition: string): void;
    clearGoal(): string | null;
    goalStatus(): string;
}

export interface SlashCommand {
    readonly name: string;
    readonly aliases?: readonly string[];
    readonly description: string;
    readonly usage?: string;
    // True when these args send the model a prompt: typed mid-chain, the
    // command then waits in the queue like a message instead of running now.
    startsTurn?(args: string): boolean;
    // Acts on the finished reply (/copy, /export): typed mid-reply, it waits in
    // the queue too, or it would act on the message before the one being written.
    // /compact waits because it swaps history for a summary, and results the
    // running turn adds meanwhile would be lost.
    readonly waitsForReply?: boolean;
    // The typed command gets no bubble in the chat (/btw).
    readonly offTranscript?: boolean;
    execute(
        args: string,
        ctx: SlashCommandContext,
    ): Promise<SlashCommandResult> | SlashCommandResult;
}
