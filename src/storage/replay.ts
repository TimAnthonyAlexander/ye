import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { PermissionMode, PermissionRule } from "../config/index.ts";
import { parseSessionRuleEvent, SESSION_RULE_EVENT } from "../permissions/index.ts";
import { toolResultMessage } from "../images/messages.ts";
import { isImageRef, isImageToolValue } from "../images/types.ts";
import type {
    Message,
    ProviderUsage,
    ReasoningDetail,
    ToolCallRequest,
} from "../providers/index.ts";
import { promptTokensOf } from "../providers/promptTokens.ts";
import type { ToolResult } from "../tools/types.ts";
import {
    COMPACTED_EVENT,
    findCleanBoundary,
    parseCompacted,
    summaryMessage,
} from "./compaction.ts";
import { getProjectSessionsDir } from "./paths.ts";
import { applySeenFilesEvent, FILES_SEEN_EVENT, type SeenFile } from "./seenFiles.ts";
import { MEMORY_SELECTED_EVENT, parseMemorySelected, type RecordedMemory } from "./memoryPick.ts";
import { NOTE_EVENT } from "./notes.ts";
import type { ToolRefusal } from "../pipeline/events.ts";

export interface PromptStartEntry {
    // Ordinal: 0-based position of this prompt within the session.
    readonly ordinal: number;
    // The globalTurnIndex of the first turn that ran for this prompt.
    // Used by /rewind to call rewindToTurn() against the right checkpoint.
    readonly firstTurnGlobalIdx: number;
    readonly preview: string;
    readonly ts: string;
    // Index in transcript[] of this prompt's user message.
    readonly historyIdx: number;
}

export interface ReplayedSession {
    // What the model has: the last compaction's summary, then every message
    // after its cut.
    readonly history: readonly Message[];
    // Every message, compacted ones included, for the chat view.
    readonly transcript: readonly Message[];
    // The size of the last request as the provider counted it, or null when
    // none was made since the last compaction or rewind.
    readonly promptTokens: number | null;
    readonly mode: PermissionMode | null;
    readonly turnsCompleted: number;
    // Maximum globalTurnIndex observed in the JSONL. Restored into
    // state.globalTurnIndex on resume so subsequent checkpoints don't collide
    // with already-written ones.
    readonly maxGlobalTurnIndex: number;
    readonly prompts: readonly PromptStartEntry[];
    // The set of (toolCallId, name, args, result) triples extracted from the
    // event stream. Used to reconstruct ChatItem rows for the resumed UI so
    // the user sees their prior tool calls instead of just plain text.
    readonly toolCalls: ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly args: unknown;
        readonly resultOk: boolean;
        readonly resultText: string;
        readonly refusal?: ToolRefusal;
        // The user was asked to allow the call.
        readonly prompted?: boolean;
    }>;
    // Last session.title event observed in the JSONL, if any. Generated once
    // on the first user message of a fresh session by a small/cheap LLM, then
    // surfaced in the resume picker and used to rename the terminal/tmux pane.
    readonly title: string | null;
    // "allow for the rest of this session" grants recorded during the session,
    // minus any that a /rewind discarded. Restored into state.sessionRules on
    // resume unless permissions.persistSessionRules is false.
    readonly sessionRules: readonly PermissionRule[];
    // The /goal still active when the file ends, if any.
    readonly goal: string | null;
    // The mode each user message in `history` was sent in, where it was recorded.
    readonly userModes: ReadonlyMap<Message, PermissionMode>;
    // Each file the model had read or written as the session last recorded it,
    // for restoreSeenFiles.
    readonly seenFiles: readonly SeenFile[];
    // The session's memory list and first pick, or null when it recorded none
    // (an older session): the resume picks then.
    readonly memory: RecordedMemory | null;
}

const MODES: readonly unknown[] = ["NORMAL", "AUTO", "PLAN"];

const NO_RESULT =
    "No result was recorded: the call was cut off before it finished, and may have run in part.";

interface RawEvent {
    readonly type?: string;
    readonly [key: string]: unknown;
}

const parseLine = (line: string): RawEvent | null => {
    if (line.length === 0) return null;
    try {
        return JSON.parse(line) as RawEvent;
    } catch {
        return null;
    }
};

const asToolResult = (result: unknown): ToolResult | null => {
    if (result && typeof result === "object" && "ok" in result) {
        const r = result as { ok: boolean; value?: unknown; error?: string };
        return r.ok ? { ok: true, value: r.value } : { ok: false, error: r.error ?? "(unknown)" };
    }
    return null;
};

const renderResultText = (result: ToolResult | null): { ok: boolean; text: string } => {
    if (!result) return { ok: false, text: "" };
    if (!result.ok) return { ok: false, text: `Error: ${result.error}` };
    const value = result.value;
    if (typeof value === "string") return { ok: true, text: value };
    if (isImageToolValue(value)) return { ok: true, text: value.text };
    return { ok: true, text: JSON.stringify(value) };
};

// Project the JSONL event stream back into a SessionState-compatible message
// list. Skips shaper.applied / mode.changed / permission.prompt events because
// they don't contribute messages directly. Permissions are explicitly NOT
// restored on resume (re-prompt always — see PERMISSIONS.md).
export const replaySessionFile = async (jsonlPath: string): Promise<ReplayedSession> => {
    const raw = await readFile(jsonlPath, "utf8");
    const lines = raw.split("\n");

    const history: Message[] = [];
    let mode: PermissionMode | null = null;
    let title: string | null = null;
    let goal: string | null = null;
    let turnsCompleted = 0;
    let maxGlobalTurnIndex = 0;
    const prompts: PromptStartEntry[] = [];
    // Each grant is tagged with the prompt it was granted under so a /rewind can
    // drop exactly the grants that came after the rewind point.
    const sessionRules: Array<{ rule: PermissionRule; promptOrdinal: number }> = [];
    const toolCalls: Array<{
        id: string;
        name: string;
        args: unknown;
        resultOk: boolean;
        resultText: string;
        refusal?: ToolRefusal;
        prompted?: boolean;
    }> = [];
    const promptedIds = new Set<string>();
    const userModes = new Map<Message, PermissionMode>();
    const seenFiles = new Map<string, SeenFile>();
    let memory: RecordedMemory | null = null;
    // `cut` is an index into `history`, which stays whole here so that a rewind
    // to a prompt a compaction covered gets the messages themselves back.
    const compactions: Array<{ readonly summary: string; readonly cut: number }> = [];
    let promptTokens: number | null = null;

    let pendingText = "";
    let pendingToolCalls: ToolCallRequest[] = [];
    let pendingReasoningDetails: readonly ReasoningDetail[] | null = null;
    let assistantPushed = false;

    // Calls in `history` without a result yet. The APIs refuse a call that is
    // not answered right after it, so one that a crash or a second prompt cut
    // off gets a stand-in, which its real result replaces if it was recorded
    // later.
    const openCalls = new Map<string, ToolCallRequest>();
    const standIns = new Map<string, { at: number; call: ToolCallRequest }>();
    const answerOpenCalls = (): void => {
        for (const [id, call] of openCalls) {
            standIns.set(id, { at: history.length, call });
            history.push({ role: "tool", tool_call_id: id, content: NO_RESULT });
        }
        openCalls.clear();
    };

    const commitAssistant = (): void => {
        if (assistantPushed) return;
        if (
            pendingText.length === 0 &&
            pendingToolCalls.length === 0 &&
            pendingReasoningDetails === null
        )
            return;
        const reasoning =
            pendingReasoningDetails && pendingReasoningDetails.length > 0
                ? { reasoning_details: pendingReasoningDetails }
                : {};
        const msg: Message =
            pendingToolCalls.length > 0
                ? {
                      role: "assistant",
                      content: pendingText.length > 0 ? pendingText : null,
                      tool_calls: pendingToolCalls,
                      ...reasoning,
                  }
                : { role: "assistant", content: pendingText, ...reasoning };
        answerOpenCalls();
        history.push(msg);
        for (const call of pendingToolCalls) openCalls.set(call.id, call);
        assistantPushed = true;
    };

    for (const line of lines) {
        const evt = parseLine(line);
        if (!evt || typeof evt.type !== "string") continue;

        switch (evt.type) {
            case "user.message": {
                commitAssistant();
                answerOpenCalls();
                if (typeof evt.content === "string") {
                    const images = Array.isArray(evt.images) ? evt.images.filter(isImageRef) : [];
                    const msg: Message = {
                        role: "user",
                        content: evt.content,
                        ...(images.length > 0 ? { images } : {}),
                    };
                    history.push(msg);
                    if (MODES.includes(evt.mode)) userModes.set(msg, evt.mode as PermissionMode);
                }
                pendingText = "";
                pendingToolCalls = [];
                pendingReasoningDetails = null;
                assistantPushed = false;
                break;
            }
            case "turn.start": {
                pendingText = "";
                pendingToolCalls = [];
                pendingReasoningDetails = null;
                assistantPushed = false;
                break;
            }
            case "model.text": {
                if (typeof evt.delta === "string") pendingText += evt.delta;
                break;
            }
            case "model.reasoningDetails": {
                if (Array.isArray(evt.details)) {
                    pendingReasoningDetails = evt.details as readonly ReasoningDetail[];
                }
                break;
            }
            case "permission.prompt": {
                const call = (evt.payload as { toolCall?: { id?: unknown } } | undefined)?.toolCall;
                if (typeof call?.id === "string") promptedIds.add(call.id);
                break;
            }
            case "model.toolCall": {
                if (
                    typeof evt.id === "string" &&
                    typeof evt.name === "string" &&
                    !pendingToolCalls.some((tc) => tc.id === evt.id)
                ) {
                    pendingToolCalls.push({
                        id: evt.id,
                        type: "function",
                        function: {
                            name: evt.name,
                            arguments: JSON.stringify(evt.args ?? {}),
                        },
                    });
                }
                break;
            }
            case "tool.start": {
                // First tool of the turn: commit the assistant message that
                // owns the tool_calls before any tool result lands.
                commitAssistant();
                break;
            }
            case "tool.end": {
                commitAssistant();
                if (typeof evt.id === "string") {
                    const result = asToolResult(evt.result);
                    const { ok, text } = renderResultText(result);
                    const msg: Message = result
                        ? toolResultMessage(evt.id, result)
                        : { role: "tool", tool_call_id: evt.id, content: text };
                    const standIn = standIns.get(evt.id);
                    if (standIn) history[standIn.at] = msg;
                    else history.push(msg);
                    openCalls.delete(evt.id);
                    standIns.delete(evt.id);
                    const matchingCall =
                        standIn?.call ?? pendingToolCalls.find((tc) => tc.id === evt.id);
                    toolCalls.push({
                        id: evt.id,
                        name:
                            typeof evt.name === "string"
                                ? evt.name
                                : (matchingCall?.function.name ?? ""),
                        args: matchingCall ? safeParseArgs(matchingCall.function.arguments) : {},
                        resultOk: ok,
                        resultText: text,
                        ...(evt.refusal === "denied" || evt.refusal === "blocked"
                            ? { refusal: evt.refusal }
                            : {}),
                        ...(promptedIds.has(evt.id) ? { prompted: true } : {}),
                    });
                }
                break;
            }
            case "turn.end": {
                commitAssistant();
                if (evt.stopReason !== "continue") turnsCompleted += 1;
                break;
            }
            case SESSION_RULE_EVENT: {
                // Not a message: it must never reach the model, only state.sessionRules.
                const rule = parseSessionRuleEvent(evt);
                if (rule) sessionRules.push({ rule, promptOrdinal: prompts.length - 1 });
                break;
            }
            case "mode.changed": {
                if (typeof evt.mode === "string") {
                    mode = evt.mode as PermissionMode;
                }
                break;
            }
            case "session.title": {
                if (typeof evt.title === "string" && evt.title.length > 0) {
                    title = evt.title;
                }
                break;
            }
            case FILES_SEEN_EVENT: {
                applySeenFilesEvent(seenFiles, evt);
                break;
            }
            case MEMORY_SELECTED_EVENT: {
                memory = parseMemorySelected(evt);
                break;
            }
            case NOTE_EVENT: {
                // In the place it was added: before the turn's model call, or
                // after its tool results. Calls still pending here were streamed
                // by a reply the user stopped and never ran, so the stop note
                // follows the reply's text alone, as it does live.
                if (!assistantPushed) pendingToolCalls = [];
                commitAssistant();
                answerOpenCalls();
                if (typeof evt.content === "string") {
                    history.push({ role: "user", content: evt.content });
                }
                break;
            }
            case COMPACTED_EVENT: {
                const compaction = parseCompacted(evt);
                if (!compaction) break;
                compactions.push({
                    summary: compaction.summary,
                    cut: findCleanBoundary(history, history.length - compaction.kept),
                });
                promptTokens = null;
                break;
            }
            case "model.usage": {
                const tokens = promptTokensOf(String(evt.provider), evt.usage as ProviderUsage);
                if (tokens > 0) promptTokens = tokens;
                break;
            }
            case "goal.set": {
                if (typeof evt.condition === "string") goal = evt.condition;
                break;
            }
            case "goal.cleared": {
                goal = null;
                break;
            }
            case "goal.update": {
                if (evt.status === "met" || evt.status === "impossible") goal = null;
                break;
            }
            case "prompt.start": {
                if (typeof evt.firstTurnGlobalIdx === "number") {
                    prompts.push({
                        ordinal: prompts.length,
                        firstTurnGlobalIdx: evt.firstTurnGlobalIdx,
                        preview: typeof evt.preview === "string" ? evt.preview : "",
                        ts: typeof evt.ts === "string" ? evt.ts : "",
                        // Last user message currently in history is this prompt.
                        historyIdx: Math.max(0, history.length - 1),
                    });
                    if (evt.firstTurnGlobalIdx > maxGlobalTurnIndex) {
                        // The last turn within this prompt is the largest
                        // globalTurnIndex used; we approximate via the next
                        // prompt's firstTurnGlobalIdx - 1, refined below.
                        maxGlobalTurnIndex = evt.firstTurnGlobalIdx;
                    }
                }
                break;
            }
            case "rewind": {
                // /rewind appends one of these to the JSONL so future replays
                // discard everything after a chosen prompt boundary. Append-
                // only invariant preserved; effect applied at read-time.
                const ordinal = typeof evt.upToPrompt === "number" ? evt.upToPrompt : -1;
                const target = prompts[ordinal];
                if (target) {
                    // /rewind forgets every file read, since the reads are rewound.
                    seenFiles.clear();
                    history.splice(target.historyIdx);
                    while ((compactions.at(-1)?.cut ?? 0) > history.length) compactions.pop();
                    promptTokens = null;
                    openCalls.clear();
                    standIns.clear();
                    prompts.splice(ordinal);
                    for (let i = sessionRules.length - 1; i >= 0; i--) {
                        if (sessionRules[i]!.promptOrdinal >= ordinal) sessionRules.splice(i, 1);
                    }
                    pendingText = "";
                    pendingToolCalls = [];
                    pendingReasoningDetails = null;
                    assistantPushed = false;
                    // Drop tool-call rows that belong to rewound turns. We
                    // can't know exactly which ones without per-turn indexing,
                    // so we conservatively drop all tool calls whose history
                    // entry no longer exists. Cheap to compute, exact result.
                    const liveIds = new Set<string>();
                    for (const m of history) {
                        if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
                            for (const tc of m.tool_calls) liveIds.add(tc.id);
                        }
                    }
                    for (let i = toolCalls.length - 1; i >= 0; i--) {
                        if (!liveIds.has(toolCalls[i]!.id)) toolCalls.splice(i, 1);
                    }
                }
                break;
            }
        }
    }

    commitAssistant();
    answerOpenCalls();

    // Refine maxGlobalTurnIndex by looking at consecutive prompt boundaries:
    // the turn before prompt[k+1].firstTurnGlobalIdx is the last turn of
    // prompt[k]. For the latest prompt, default to firstTurnGlobalIdx (a
    // conservative lower bound — actual max might be higher if the prompt
    // ran multiple turns, but on resume we'll just bump from there).
    for (let i = 0; i < prompts.length; i++) {
        const next = prompts[i + 1];
        const cur = prompts[i];
        if (!cur) continue;
        const candidate = next ? next.firstTurnGlobalIdx - 1 : cur.firstTurnGlobalIdx;
        if (candidate > maxGlobalTurnIndex) maxGlobalTurnIndex = candidate;
    }

    const compaction = compactions.at(-1);
    return {
        history: compaction
            ? [summaryMessage(compaction.summary), ...history.slice(compaction.cut)]
            : history,
        transcript: history,
        promptTokens,
        mode,
        turnsCompleted,
        maxGlobalTurnIndex,
        prompts,
        toolCalls,
        title,
        sessionRules: sessionRules.map((entry) => entry.rule),
        goal,
        userModes,
        seenFiles: [...seenFiles.values()],
        memory,
    };
};

const safeParseArgs = (raw: string): unknown => {
    try {
        return JSON.parse(raw);
    } catch {
        return {};
    }
};

export interface SessionSummary {
    readonly sessionId: string;
    readonly path: string;
    readonly modifiedAt: string;
    readonly preview: string;
    readonly userMessageCount: number;
    // Last persisted session.title, if the title generator ever ran and
    // succeeded for this session. Null when never generated (e.g., session
    // recorded before this feature shipped, or generator failed/was skipped).
    readonly title: string | null;
}

const isJsonl = (name: string): boolean => name.endsWith(".jsonl");
const isNotFoundError = (err: unknown): boolean =>
    err instanceof Error && (err as NodeJS.ErrnoException).code === "ENOENT";

// Lists per-project sessions, newest-modified first. The preview is the first
// user message text, truncated to 80 chars. Empty sessions (only opened, never
// used) are skipped — they're not useful resume targets.
export const listProjectSessions = async (
    projectId: string,
): Promise<readonly SessionSummary[]> => {
    const dir = getProjectSessionsDir(projectId);
    let entries: string[];
    try {
        entries = await readdir(dir);
    } catch (err) {
        if (isNotFoundError(err)) return [];
        throw err;
    }

    const summaries: SessionSummary[] = [];
    for (const name of entries) {
        if (!isJsonl(name)) continue;
        const path = join(dir, name);
        let modifiedAt = "";
        try {
            const s = await stat(path);
            if (!s.isFile()) continue;
            modifiedAt = s.mtime.toISOString();
        } catch {
            continue;
        }

        const sessionId = name.replace(/\.jsonl$/, "");
        let preview = "";
        let userMessageCount = 0;
        let title: string | null = null;

        try {
            const raw = await readFile(path, "utf8");
            for (const line of raw.split("\n")) {
                const evt = parseLine(line);
                if (!evt) continue;
                if (evt.type === "user.message") {
                    userMessageCount += 1;
                    if (preview.length === 0 && typeof evt.content === "string") {
                        const trimmed = evt.content.trim().replace(/\s+/g, " ");
                        preview = trimmed.length > 80 ? `${trimmed.slice(0, 77)}…` : trimmed;
                    }
                } else if (
                    evt.type === "session.title" &&
                    typeof evt.title === "string" &&
                    evt.title.length > 0
                ) {
                    title = evt.title;
                }
            }
        } catch {
            continue;
        }

        if (userMessageCount === 0) continue;
        summaries.push({ sessionId, path, modifiedAt, preview, userMessageCount, title });
    }

    summaries.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    return summaries;
};
