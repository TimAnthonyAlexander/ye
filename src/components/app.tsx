import { Box, Text, useApp, useInput, useStdin, useStdout } from "ink";
import { existsSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import pkg from "../../package.json" with { type: "json" };
import {
    completeCommand,
    dispatch,
    loadMarkdownCommands,
    matchCommands,
    parseSlash,
    setExtraCommands,
    setMarkdownCommands,
    type OutputSink,
    type PickerPayload,
    type SlashCommand,
    type SlashCommandContext,
} from "../commands/index.ts";
import { runAside } from "../commands/aside.ts";
import { runInstall } from "../commands/lsp.ts";
import { ensureDarioReady } from "../dario/setup.ts";
import { planTargetFor, readPlanUsage } from "../dario/usage.ts";
import { DARIO_OPENAI_PROVIDER_ID } from "../providers/dario/chatgpt.ts";
import { refreshDarioModels } from "../providers/dario/discovery.ts";
import { DARIO_PROVIDER_ID } from "../providers/dario/index.ts";
import { pushKittyKeyboard } from "../ui/kittyKeyboard.ts";
import { enableBracketedPaste, onEmptyPaste } from "../ui/bracketedPaste.ts";
import { bunImage } from "../images/bunImage.ts";
import { addDraftImage, type ImageDraft, newImageDraft, takeDraftImages } from "../images/draft.ts";
import { isTempScreenshot, replaceImagePaths } from "../images/paste.ts";
import { imageDir, prepareClipboardImage, prepareImageFile } from "../images/prepare.ts";
import type { ImageRef } from "../images/types.ts";
import { toAbsolutePath } from "../tools/paths.ts";
import { type InstallOffer, pendingOffers, recordDecline } from "../lsp/install/index.ts";
import { runManualCompact } from "../pipeline/shapers/manualCompact.ts";
import { idleCompactDelayMs, runIdleCompact } from "../pipeline/shapers/idleCompact.ts";
import { cancelScheduledWakeup } from "../pipeline/scheduledWakeup.ts";
import {
    buildSkillToolDescription,
    loadSkillRegistry,
    skillToSlashCommand,
    type SkillRegistry,
} from "../skills/index.ts";
import { buildContextSnapshot } from "../context/snapshot.ts";
import { setSkillRegistry } from "../tools/skill/index.ts";
import {
    expandMentions,
    type ExpandedAttachment,
    findActiveMention,
    type IndexEntry,
    loadFileIndex,
    matchFiles,
    type MentionOption,
} from "../mentions/index.ts";
import { findActiveEmoji, matchEmojis } from "../emoji/index.ts";
import {
    applyConfigEdits,
    type Config,
    type ConfigEdit,
    type ConfigRow,
    DEFAULT_COMPACT_THRESHOLD,
    loadConfig,
    type LoadResult,
    type PermissionMode,
    persistPermissionRule,
    saveConfig,
    withPermissionRule,
} from "../config/index.ts";
import {
    deriveAlwaysRule,
    type PermissionPromptPayload,
    type PromptResponse,
    restoredSessionRules,
    sessionRulesPersisted,
} from "../permissions/index.ts";
import { createSessionState, queryLoop, type SessionState } from "../pipeline/index.ts";
import { resetShapingFlags } from "../pipeline/state.ts";
import {
    anyBackgroundRunning,
    waitForAnyBackgroundCompletion,
    WAKEUP_REMINDERS,
} from "../pipeline/backgroundWakeup.ts";
import type { Message, ToolCallRequest } from "../providers/index.ts";
import type { ReplayedSession } from "../storage/index.ts";
import { estimateTokens } from "../pipeline/shapers/tokens.ts";
import {
    defaultModelFor,
    findModel,
    type KeyPromptPayload,
    type Provider,
    tryBuildProvider,
} from "../providers/index.ts";
import { findFreeModelLabel } from "../providers/openrouter/freeModels.ts";
import { stripAllReasoningDetails } from "../providers/openrouter/reasoningPolicy.ts";
import { clearPinnedUpstreams } from "../pipeline/routing.ts";
import { type GitInfo, readGitSnapshot } from "../pipeline/gitStatus.ts";
import {
    appendHistory,
    generateSessionTitle,
    getProjectId,
    listProjectSessions,
    loadHistory,
    loadSessionUsage,
    openExistingSession,
    openSession,
    recordSessionRule,
    recordSessionTitle,
    replaySessionFile,
    resetTerminalTitle,
    resolveTitle,
    resolveTitleCall,
    rewindToTurn,
    type SessionHandle,
    type SessionSummary,
    writeTerminalTitle,
} from "../storage/index.ts";
import {
    generateSuggestion,
    lastRoleText,
    NO_SUGGESTION,
    reduceSuggestion,
    shouldGenerateSuggestion,
    type SuggestionEvent,
    type SuggestionState,
} from "../suggest/index.ts";
import { cycleMode } from "../ui/keybinds.ts";
import { reportStatus } from "../ui/programStatus.ts";
import { toolStatusLine } from "./runSummary.ts";
import { permissionStatusLine, replyStatusLine } from "./statusLines.ts";
import { refreshUpdateStatus, type UpdateStatus } from "../update/check.ts";
import { withPersistedModel, type PersistedModel } from "../cli/overrides.ts";
import { Chat, type ChatItem, computeDynamicStart, newChatItemId } from "./chat.tsx";
import {
    flushNotices,
    formatIdleCompactNotice,
    formatShaperNotice,
    NO_NOTICES,
    reduceRetryNotice,
    retryLimits,
    type NoticeState,
} from "./notices.ts";
import { ChatInput, type ChatInputHandle } from "./input.tsx";
import { runBangCommand } from "./bangCommand.ts";
import { runEventHooks } from "../hooks/index.ts";
import { destroyBackgroundManager, getBackgroundManager } from "../tools/bash/background.ts";
import {
    destroyBackgroundSubagentManager,
    getBackgroundSubagentManager,
    type BackgroundSubagentTask,
    type SubagentItem,
} from "../subagents/background.ts";
import { destroyMonitorManager, getMonitorManager } from "../monitors/index.ts";
import { shutdownBrowser } from "../browser/index.ts";
import { shutdownMcp } from "../mcp/index.ts";
import { Home, HOME_MIN_COLS, HOME_MIN_ROWS } from "./home.tsx";
import { LspOffer } from "./lspOffer.tsx";
import { pickTip } from "./homeTips.ts";
import { KeyPrompt } from "./keyPrompt.tsx";
import { MentionPicker } from "./mentionPicker.tsx";
import { PermissionPrompt } from "./permissionPrompt.tsx";
import { Picker } from "./picker.tsx";
import { ConfigEditor } from "./configEditor.tsx";
import { SubagentTabBar } from "./subagentTabBar.tsx";
import { planUsageBlock } from "./planUsageLayout.ts";
import { SubagentTranscript } from "./subagentTranscript.tsx";
import { dropLeadingBlankLines, splitFinished } from "./streamBlocks.ts";
import { LiveRegion } from "./liveRegion.tsx";
import { SlashPicker } from "./slashPicker.tsx";
import { EmojiPicker } from "./emojiPicker.tsx";
import { type PlanReading, StatusBar } from "./statusBar.tsx";
import { contextPct, displayModel, NO_COST, type SessionCost, statusCost } from "./statusLayout.ts";
import type { ToolCallEntry } from "./toolCall.tsx";
import type { ToolRefusal } from "../pipeline/events.ts";
import { UserQuestion, type UserQuestionPayload } from "./userQuestion.tsx";
import { theme } from "../ui/theme.ts";

type QueuedSend =
    | {
          readonly kind: "user";
          readonly id: string;
          readonly text: string;
          readonly expanded: string;
          readonly attachments: readonly ExpandedAttachment[];
          readonly images: readonly ImageRef[];
      }
    | { readonly kind: "hidden"; readonly prompt: string };

interface QueuedDisplayItem {
    readonly id: string;
    readonly text: string;
}

interface AppProps {
    readonly config: LoadResult;
    // Set only when --model/--provider rewrote the in-memory config: the model
    // identity to write back if anything persists the config this run.
    readonly persistedModel?: PersistedModel | null;
    // When set, App opens the resume picker (or loads the named session
    // directly) instead of starting a fresh transcript on mount.
    readonly resumeOnStart?: boolean;
    readonly resumeSessionId?: string | null;
    readonly modeOnStart?: string | null;
}

interface PendingPrompt {
    readonly payload: PermissionPromptPayload;
    readonly respond: (r: PromptResponse) => void;
}

interface PendingUserQuestion {
    readonly payload: UserQuestionPayload;
    readonly respond: (answer: string) => void;
}

interface PendingPicker {
    readonly payload: PickerPayload;
    readonly respond: (id: string | null) => void;
}

interface PendingKeyPrompt {
    readonly payload: KeyPromptPayload;
    readonly respond: (key: string | null) => void;
}

interface PendingConfigEditor {
    readonly rows: readonly ConfigRow[];
    readonly respond: (edits: readonly ConfigEdit[] | null) => void;
}

const PLAN_IDLE_REFRESH_MS = 120_000;

const prettyCwd = (): string => {
    const cwd = process.cwd();
    const home = homedir();
    return cwd === home ? "~" : cwd.startsWith(`${home}/`) ? `~${cwd.slice(home.length)}` : cwd;
};

const projectHasNotes = (cwd: string): boolean =>
    existsSync(join(cwd, "CLAUDE.md")) || existsSync(join(cwd, "YE.md"));

const getUsername = (): string | null => {
    try {
        const u = userInfo().username;
        return u.length > 0 ? u : null;
    } catch {
        return null;
    }
};

const formatElapsed = (totalSec: number): string => {
    if (totalSec < 60) return `${totalSec}s`;
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return s === 0 ? `${m}m` : `${m}m ${s}s`;
};

const safeParseArgs = (raw: string): unknown => {
    try {
        return JSON.parse(raw);
    } catch {
        return {};
    }
};

// Convert a replayed Message[] back into the ChatItem[] the live UI uses.
// Tool messages are skipped — their content is already captured by the tool
// call entry's result. Tool calls inherit ok/error status and result text from
// the replay's parallel toolCalls array (looked up by id).
const buildItemsFromReplay = (replayed: ReplayedSession): ChatItem[] => {
    const items: ChatItem[] = [];
    interface ResultRow {
        readonly ok: boolean;
        readonly text: string;
        readonly args: unknown;
        readonly refusal?: ToolRefusal;
        readonly prompted?: boolean;
    }
    const resultsById = new Map<string, ResultRow>();
    for (const tc of replayed.toolCalls) {
        resultsById.set(tc.id, {
            ok: tc.resultOk,
            text: tc.resultText,
            args: tc.args,
            ...(tc.refusal !== undefined ? { refusal: tc.refusal } : {}),
            ...(tc.prompted === true ? { prompted: true } : {}),
        });
    }

    for (const msg of replayed.history as readonly Message[]) {
        if (msg.role === "user" && typeof msg.content === "string") {
            items.push({
                kind: "message",
                id: newChatItemId(),
                role: "user",
                content: msg.content,
            });
            continue;
        }
        if (msg.role === "assistant") {
            const text = typeof msg.content === "string" ? msg.content : "";
            if (text.length > 0) {
                items.push({
                    kind: "message",
                    id: newChatItemId(),
                    role: "assistant",
                    content: text,
                });
            }
            for (const tc of (msg.tool_calls ?? []) as readonly ToolCallRequest[]) {
                const row = resultsById.get(tc.id);
                const args = row?.args ?? safeParseArgs(tc.function.arguments);
                items.push({
                    kind: "toolCall",
                    entry: {
                        id: tc.id,
                        name: tc.function.name,
                        args,
                        status: row ? (row.ok ? "done" : "error") : "done",
                        ...(row?.refusal !== undefined ? { refusal: row.refusal } : {}),
                        ...(row?.prompted === true ? { prompted: true } : {}),
                        ...(row
                            ? {
                                  result: row.ok
                                      ? { ok: true, value: row.text }
                                      : { ok: false, error: row.text },
                              }
                            : {}),
                    },
                });
            }
        }
    }
    return items;
};

const NO_CHAT_ITEMS: readonly ChatItem[] = [];

const toChatItem = (item: SubagentItem): ChatItem => {
    if (item.kind === "text") {
        return { kind: "message", id: item.id, role: "assistant", content: item.content };
    }
    if (item.kind === "user") {
        return { kind: "message", id: item.id, role: "user", content: item.content };
    }
    const entry: ToolCallEntry = {
        id: item.id,
        name: item.name,
        args: item.args,
        status: item.status,
        ...(item.progress ? { progress: item.progress } : {}),
    };
    return { kind: "toolCall", entry };
};

export const App = ({
    config,
    persistedModel,
    resumeOnStart,
    resumeSessionId,
    modeOnStart,
}: AppProps) => {
    const initialCfg = config.config;
    const { exit } = useApp();
    const [mode, setMode] = useState<PermissionMode>(
        (modeOnStart as PermissionMode | undefined) ??
            initialCfg.permissions?.defaultMode ??
            "NORMAL",
    );
    const [providerId, setProviderId] = useState<string>(initialCfg.defaultProvider);
    const [model, setModelState] = useState<string>(initialCfg.defaultModel.model);
    const modelLabel = findModel(model)?.label ?? findFreeModelLabel(model) ?? model;
    const [items, setItems] = useState<ChatItem[]>([]);
    const [homeRecents, setHomeRecents] = useState<readonly SessionSummary[]>([]);
    const [homeRecentsLoaded, setHomeRecentsLoaded] = useState(false);
    const [homeTip, setHomeTip] = useState<string>(() => pickTip(projectHasNotes(process.cwd())));
    const homeUsername = useMemo<string | null>(() => getUsername(), []);
    const [streamingText, setStreamingText] = useState("");
    const [streamingContinues, setStreamingContinues] = useState(false);
    const [streaming, setStreaming] = useState(false);
    const [pendingPrompt, setPendingPrompt] = useState<PendingPrompt | null>(null);
    const [pendingUserQuestion, setPendingUserQuestion] = useState<PendingUserQuestion | null>(
        null,
    );
    const [pendingPicker, setPendingPicker] = useState<PendingPicker | null>(null);
    const [pendingKeyPrompt, setPendingKeyPrompt] = useState<PendingKeyPrompt | null>(null);
    const [pendingConfigEditor, setPendingConfigEditor] = useState<PendingConfigEditor | null>(
        null,
    );
    // At most one language-server install offer, surfaced once per session
    // start. Never a queue: the second one waits for the next session.
    const [lspOffer, setLspOffer] = useState<InstallOffer | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [bootError, setBootError] = useState<string | null>(null);
    const [currentInput, setCurrentInput] = useState("");
    const [currentCursor, setCurrentCursor] = useState(0);
    const [fileIndex, setFileIndex] = useState<readonly IndexEntry[]>([]);
    const [mentionActive, setMentionActive] = useState(0);
    // When set, the picker is suppressed for this exact query string until the
    // user edits the mention (causing the query to change) — that's how Esc
    // closes the picker without preventing it from reopening on `@`.
    const [dismissedMentionQuery, setDismissedMentionQuery] = useState<string | null>(null);
    const [slashActive, setSlashActive] = useState(0);
    const [dismissedSlashQuery, setDismissedSlashQuery] = useState<string | null>(null);
    const [emojiActive, setEmojiActive] = useState(0);
    const [dismissedEmojiQuery, setDismissedEmojiQuery] = useState<string | null>(null);
    // Index up to which `items` has been committed to Ink's <Static>
    // (scrollback). Advanced eagerly via useLayoutEffect below — every
    // stable, non-trailing-mergeable item is committed as soon as it
    // settles. Anything still in the live region re-renders on every
    // animation frame; keeping that region small is what prevents Ink from
    // falling back to clearTerminal-based redraws on a tall conversation.
    const [committedCount, setCommittedCount] = useState(0);
    const [chainActive, setChainActive] = useState(false);
    // Bumped whenever items are replaced wholesale (rotateSession, loadSession,
    // runRewindFlow). Used as a key on <Chat> to force a remount — Ink's
    // <Static> is append-only and won't re-emit items it has previously sent
    // to scrollback, so after a terminal clear we need a fresh Static to
    // reprint the new history.
    const [chatKey, setChatKey] = useState(0);
    const bumpChatKey = (): void => setChatKey((k) => k + 1);
    // Toggled with Ctrl+O: expanded read-groups plus full tool results.
    const [verbose, setVerbose] = useState(false);
    const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
    const [suggestion, setSuggestion] = useState<SuggestionState>(NO_SUGGESTION);
    const suggestionRef = useRef<SuggestionState>(NO_SUGGESTION);
    const dispatchSuggestion = (event: SuggestionEvent): void => {
        const next = reduceSuggestion(suggestionRef.current, event);
        if (next === suggestionRef.current) return;
        suggestionRef.current = next;
        setSuggestion(next);
    };

    const stateRef = useRef<SessionState | null>(null);
    const sessionRef = useRef<SessionHandle | null>(null);
    const providerRef = useRef<Provider | null>(null);
    // Loaded asynchronously after session boot. Held in a ref so /context can
    // include skill manifests in its snapshot without forcing a re-render when
    // the registry arrives.
    const skillRegistryRef = useRef<SkillRegistry | null>(null);
    // True once a session.title has been generated (or restored from a
    // resumed session). Gates the one-shot title generator so the second user
    // message doesn't fire a fresh title call.
    const titleGeneratedRef = useRef(false);
    // Mutable, in-memory mirror of the on-disk config. tryBuildProvider returns
    // an updated cfg when a key is persisted; we write it here so subsequent
    // builds and queryLoop calls see the new key without a stale closure.
    const cfgRef = useRef<Config>(initialCfg);
    // Retry/shaper notices coalesce per turn; reset on turn.start, summarised
    // on turn.end.
    const noticesRef = useRef<NoticeState>(NO_NOTICES);
    const streamingRef = useRef(false);
    const queueRef = useRef<QueuedSend[]>([]);
    const abortRef = useRef<AbortController | null>(null);
    const bgWakeupRef = useRef<AbortController | null>(null);
    const idleCompactRef = useRef<AbortController | null>(null);
    const chatInputRef = useRef<ChatInputHandle | null>(null);
    const imageDraftRef = useRef<ImageDraft>(newImageDraft());
    // Track total work time across a chain of queued sends so the
    // "Worked for Xs" message reflects the full hand-off duration, not just
    // the final turn.
    const chainStartRef = useRef<number | null>(null);
    const chainFailedRef = useRef(false);
    // The error that ended the chain, if one did, as opposed to a Ctrl+C.
    const chainErrorRef = useRef<string | null>(null);
    const [queuedCount, setQueuedCount] = useState(0);
    // Pending user messages waiting for the in-flight turn to finish. Kept out
    // of `items` so streaming output doesn't push them up the scrollback —
    // they're rendered in a pinned panel above the input until drained.
    const [queuedDisplay, setQueuedDisplay] = useState<readonly QueuedDisplayItem[]>([]);
    const [usedTokens, setUsedTokens] = useState(0);
    const [contextWindow, setContextWindow] = useState(0);
    const [bgTaskCount, setBgTaskCount] = useState(0);
    const [monitorCount, setMonitorCount] = useState(0);
    const [plan, setPlan] = useState<PlanReading | null>(null);
    // Set by the plan-usage effect for the provider in use; turn.end calls it
    // with force so the numbers land with the reply that produced them.
    const refreshPlanRef = useRef<(force: boolean) => void>(() => {});
    const [gitInfo, setGitInfo] = useState<GitInfo | null>(null);
    // null = normal chat view, "main" = tabs visible, task id = inside subagent
    const [subagentView, setSubagentView] = useState<string | null>(null);
    const [subagentTasks, setSubagentTasks] = useState<readonly BackgroundSubagentTask[]>([]);
    // Lives here rather than in the tab list because the steer composer runs
    // alongside it and must not eat the confirm keystroke.
    const [pendingKill, setPendingKill] = useState<string | null>(null);
    // When true, arrow keys go to the tab bar instead of history.
    const [tabBarFocused, setTabBarFocused] = useState(false);
    const [sessionCost, setSessionCost] = useState<SessionCost>(NO_COST);
    const [history, setHistory] = useState<readonly string[]>([]);
    // Mirror of `history` so send() can dedup against the most-recent entry
    // without re-rendering on every read.
    const historyRef = useRef<readonly string[]>([]);
    // Recompute the commit boundary synchronously after each render that
    // changes items or streaming, before Ink writes to the terminal. This is
    // why we use useLayoutEffect rather than useEffect: a useEffect runs
    // after Ink's stdout flush, which would briefly draw the just-completed
    // tool call inside the live region before promoting it to <Static> on
    // the next frame — exactly the kind of one-frame artifact we're trying
    // to eliminate. Math.max enforces monotonicity since <Static> is
    // append-only; the boundary is reset to 0 explicitly in rotateSession.
    //
    // `streaming` drops between the turns of one chain, so on its own it would
    // commit a run of routine calls at every model call and a run could never
    // span two of them. `chainActive` holds the boundary until the chain ends.
    useLayoutEffect(() => {
        const target =
            streaming || chainActive ? computeDynamicStart(items, verbose) : items.length;
        setCommittedCount((prev) => (target > prev ? target : prev));
    }, [items, streaming, chainActive, verbose]);

    // dario's per-seat plan usage for the block under the status bar, and its
    // model list for the title pick. Read at startup, forced at every turn.end,
    // and on a slow idle timer. dario knows a Claude seat's usage only from
    // responses it served, so after a proxy restart the startup read is empty
    // and the first reply is the moment real numbers exist: waiting for the
    // timer left them missing for up to a minute. All of it is a local read
    // that sends nothing upstream, and nothing on the turn path awaits it.
    useEffect(() => {
        const target = planTargetFor(cfgRef.current, providerId);
        setPlan(null);
        refreshPlanRef.current = () => {};
        if (target === null) return;
        let cancelled = false;
        const key = target.apiKey ? { apiKey: target.apiKey } : {};
        void refreshDarioModels(
            target.proxyUrl,
            target.provider === "claude" ? "claude" : "chatgpt",
            key,
        );
        const refresh = (force: boolean): void => {
            readPlanUsage(target.proxyUrl, { ...key, force })
                .then((usage) => {
                    if (!cancelled) setPlan({ provider: target.provider, usage });
                })
                .catch(() => {});
        };
        refreshPlanRef.current = refresh;
        refresh(false);
        const timer = setInterval(() => refresh(false), PLAN_IDLE_REFRESH_MS);
        return () => {
            cancelled = true;
            refreshPlanRef.current = () => {};
            clearInterval(timer);
        };
    }, [providerId]);

    // The branch before the first turn; after that it rides on the per-turn
    // git status read (pipeline/gitStatus.ts). Never polled.
    useEffect(() => {
        let cancelled = false;
        void readGitSnapshot(process.cwd()).then((snap) => {
            if (!cancelled && snap !== null) setGitInfo(snap.info);
        });
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        let cancelled = false;
        loadHistory()
            .then((entries) => {
                if (cancelled) return;
                historyRef.current = entries;
                setHistory(entries);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, []);

    // Terminal resize handling. <Static>-committed items live in scrollback
    // at whatever width was current when they were emitted. After a resize,
    // the terminal soft-wraps those rows at the new width, but Ink's internal
    // row count for the live region still reflects the OLD layout — which
    // leaves the input box (and any other live siblings) drawing on top of
    // the wrong rows, producing the "broken" cascade. The fix mirrors what
    // rotateSession does for a session reset: clear screen+scrollback, reset
    // the commit boundary, and remount <Chat> via chatKey so every item
    // re-emits to scrollback at the new width. Debounced so a slow drag of
    // the terminal corner doesn't fire dozens of clears.
    const { stdout } = useStdout();
    const { stdin, setRawMode, isRawModeSupported } = useStdin();

    // Same handoff Ctrl+G uses for $EDITOR: the callback runs synchronously so
    // Ink's event loop is blocked while the child owns the terminal.
    const suspendTty = <T,>(fn: () => T): T => {
        const tty = stdin.isTTY === true;
        if (isRawModeSupported) setRawMode(false);
        if (tty) stdin.setRawMode(false);
        try {
            return fn();
        } finally {
            if (tty) stdin.setRawMode(true);
            if (isRawModeSupported) setRawMode(true);
            pushKittyKeyboard();
            enableBracketedPaste();
        }
    };

    const [termCols, setTermCols] = useState(stdout?.columns ?? 80);
    const [termRows, setTermRows] = useState(stdout?.rows ?? 24);
    useEffect(() => {
        if (!stdout) return;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const onResize = (): void => {
            setTermCols(stdout.columns ?? 80);
            setTermRows(stdout.rows ?? 24);
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
                setCommittedCount(0);
                bumpChatKey();
            }, 50);
        };
        stdout.on("resize", onResize);
        return () => {
            if (timer) clearTimeout(timer);
            stdout.off("resize", onResize);
        };
    }, [stdout]);

    const refreshBgCount = (): void => {
        const s = stateRef.current;
        if (s) {
            const bashCount = getBackgroundManager(s.sessionId).runningCount();
            const subagentCount = getBackgroundSubagentManager(s.sessionId).runningCount();
            setBgTaskCount(bashCount + subagentCount);
            setMonitorCount(getMonitorManager(s.sessionId).runningCount());
        }
    };

    // Same path SendMessage takes: a running agent queues the message, a
    // completed one is resumed under its own id.
    const steerSubagent = (taskId: string, text: string): string => {
        const s = stateRef.current;
        const provider = providerRef.current;
        if (!s || !provider) return "no active session";
        const result = getBackgroundSubagentManager(s.sessionId).message(taskId, text, {
            parentProjectId: s.projectId,
            parentProjectRoot: s.projectRoot,
            parentSessionId: s.sessionId,
            contextWindow: s.contextWindow,
            config: cfgRef.current,
            provider,
            signal: new AbortController().signal,
        });
        if (!result.ok) return result.error;
        if (result.kind === "resumed") {
            refreshBgCount();
            void armBackgroundWakeup();
        }
        return "";
    };

    const killSubagent = (taskId: string): void => {
        const s = stateRef.current;
        if (!s) return;
        getBackgroundSubagentManager(s.sessionId).kill(taskId);
        refreshBgCount();
    };

    // Poll the background subagent manager when tabs are visible so items and
    // statuses update live.
    useEffect(() => {
        if (subagentView === null) return;
        const id = setInterval(() => {
            const s = stateRef.current;
            if (!s) return;
            const mgr = getBackgroundSubagentManager(s.sessionId);
            const tasks: BackgroundSubagentTask[] = [];
            for (const t of mgr.allTasks()) {
                if (t.status === "running" || !t.delivered) tasks.push(t);
            }
            // Auto-hide tabs when no tasks remain.
            if (tasks.length === 0) {
                setSubagentView(null);
                setTabBarFocused(false);
            } else {
                setSubagentTasks(tasks);
                // Stay in a finished subagent's transcript until the parent drains
                // it — that is when its final output is worth reading, and when a
                // steer typed at it has to be refused to the user's face.
                if (subagentView !== "main" && !tasks.some((t) => t.id === subagentView)) {
                    setSubagentView("main");
                    setTabBarFocused(true);
                }
            }
        }, 500);
        return () => clearInterval(id);
    }, [subagentView]);

    // <Static> writes committed items into the terminal's own scrollback, so
    // blanking Chat's props cannot unprint them: without this the whole main
    // conversation stayed on screen and the subagent transcript drew *under*
    // it. Clear on the way in; on the way out repaint exactly the way resize
    // and Ctrl+O do, so <Static> re-emits the conversation at full length.
    const viewingTranscript = subagentView !== null && subagentView !== "main";
    const wasViewingTranscript = useRef(false);
    useEffect(() => {
        if (viewingTranscript === wasViewingTranscript.current) return;
        wasViewingTranscript.current = viewingTranscript;
        process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
        if (!viewingTranscript) {
            setCommittedCount(0);
            bumpChatKey();
        }
    }, [viewingTranscript]);

    const recordHistory = (text: string): void => {
        if (historyRef.current[0] === text) return;
        const next = [text, ...historyRef.current];
        historyRef.current = next;
        setHistory(next);
        appendHistory(text).catch(() => {});
    };

    const addSystemMessage = (text: string): void => {
        setItems((prev) => [...prev, { kind: "system", id: newChatItemId(), content: text }]);
    };

    const currentImageDir = (): string | null => {
        const state = stateRef.current;
        return state ? imageDir(state.projectId, state.sessionId) : null;
    };

    // A pasted image path becomes a tag only for a file that exists: anything
    // else stays the text it was. A macOS screenshot thumbnail's file can be
    // gone already, and its image is then read off the clipboard instead.
    const pasteText = (text: string): string => {
        const dir = currentImageDir();
        if (dir === null) return text;
        const replaced = replaceImagePaths(text, (path) => {
            const abs = toAbsolutePath(path, process.cwd());
            if (existsSync(abs)) {
                return addDraftImage(imageDraftRef.current, (tag) =>
                    prepareImageFile(abs, { dir, tag }),
                );
            }
            if (isTempScreenshot(abs) && bunImage()?.hasClipboardImage() === true) {
                return addDraftImage(imageDraftRef.current, (tag) =>
                    prepareClipboardImage({ dir, tag }),
                );
            }
            return null;
        });
        return replaced ?? text;
    };

    const pasteClipboardImage = (): void => {
        const dir = currentImageDir();
        if (dir === null) return;
        if (bunImage()?.hasClipboardImage() !== true) {
            addSystemMessage("No image on the clipboard.");
            return;
        }
        const tag = addDraftImage(imageDraftRef.current, (t) =>
            prepareClipboardImage({ dir, tag: t }),
        );
        chatInputRef.current?.insert(`${tag} `);
    };
    const pasteClipboardImageRef = useRef(pasteClipboardImage);
    pasteClipboardImageRef.current = pasteClipboardImage;
    useEffect(() => onEmptyPaste(() => pasteClipboardImageRef.current()), []);

    // Progress lines are batched into whole chat items rather than mutated in
    // place: outside a stream every item is committed to Ink's <Static> as soon
    // as it settles, and a committed item never re-renders.
    const streamOutput = (): OutputSink => {
        let buffer: string[] = [];
        let timer: ReturnType<typeof setTimeout> | null = null;
        const flush = (): void => {
            timer = null;
            if (buffer.length === 0) return;
            const text = buffer.join("\n");
            buffer = [];
            addSystemMessage(text);
        };
        return {
            write: (line: string) => {
                buffer.push(line);
                if (timer === null) timer = setTimeout(flush, 400);
            },
            close: () => {
                if (timer !== null) clearTimeout(timer);
                flush();
            },
        };
    };

    // "allow_always" never reaches the pipeline: it is a UI-level shorthand for
    // "allow this call, and write a narrow rule to the config". The current call
    // goes through as allow_once so the session never gains a grant wider than
    // the rule the user just read on screen.
    const applyPromptDecision = (
        payload: PermissionPromptPayload,
        decision: PromptResponse,
    ): PromptResponse => {
        if (decision === "allow_always") {
            const derived = deriveAlwaysRule(payload.toolCall);
            if (derived.kind === "none") {
                addSystemMessage(
                    `Allowed for this session only — no narrow always-rule could be derived (${derived.reason}).`,
                );
                return "allow_session";
            }
            stateRef.current?.sessionRules.push(derived.rule);
            cfgRef.current = withPermissionRule(cfgRef.current, derived.rule);
            void persistPermissionRule(derived.rule)
                .then(() => addSystemMessage(`Always allowing ${derived.text}.`))
                .catch((e: unknown) =>
                    addSystemMessage(
                        `Could not save ${derived.text}: ${e instanceof Error ? e.message : String(e)}`,
                    ),
                );
            return "allow_once";
        }
        if (decision === "allow_session" && sessionRulesPersisted(cfgRef.current)) {
            const session = sessionRef.current;
            if (session) {
                void recordSessionRule(session, {
                    effect: "allow",
                    tool: payload.toolCall.name,
                }).catch(() => {});
            }
        }
        return decision;
    };

    const refreshHome = (projectId: string): void => {
        setHomeTip(pickTip(projectHasNotes(process.cwd())));
        listProjectSessions(projectId)
            .then((sessions) => {
                setHomeRecents(sessions);
                setHomeRecentsLoaded(true);
            })
            .catch(() => setHomeRecentsLoaded(true));
    };

    const syncQueueDisplay = (): void => {
        setQueuedCount(queueRef.current.length);
        setQueuedDisplay(
            queueRef.current
                .filter((q): q is Extract<QueuedSend, { kind: "user" }> => q.kind === "user")
                .map((q) => ({ id: q.id, text: q.text })),
        );
    };

    // ↑ on an empty input pulls every queued message back out for editing, one
    // per line, so they go out again as one message — the queue sends as one
    // prompt anyway. Only the raw typed text is restored: mentions are
    // re-expanded (and their attachments rebuilt) when it's submitted again.
    // Hidden prompts stay queued; they were never typed.
    const popQueuedForEdit = (): string | null => {
        const typed = queueRef.current.filter(
            (q): q is Extract<QueuedSend, { kind: "user" }> => q.kind === "user",
        );
        if (typed.length === 0) return null;
        queueRef.current = queueRef.current.filter((q) => q.kind !== "user");
        syncQueueDisplay();
        return typed.map((q) => q.text).join("\n");
    };

    const appendUserToChat = (text: string, attachments: readonly ExpandedAttachment[]): void => {
        const userItem: ChatItem = {
            kind: "message",
            id: newChatItemId(),
            role: "user",
            content: text,
        };
        const readItems: ChatItem[] = attachments.map((a) => ({
            kind: "toolCall",
            entry: {
                id: newChatItemId(),
                name: "Read",
                args: { path: a.abs },
                status: "done",
                result: { ok: true, value: "" },
            },
        }));
        // First message of a fresh session: prepend a small Ye banner so the
        // wordmark sits at the top of scrollback. It scrolls away naturally
        // once enough rows accumulate — relative, not pinned.
        setItems((prev) => {
            const lead: ChatItem[] =
                prev.length === 0
                    ? [
                          {
                              kind: "banner",
                              id: newChatItemId(),
                              version: pkg.version,
                              providerId,
                              model: displayModel(modelLabel),
                              cwd: prettyCwd(),
                          },
                      ]
                    : [];
            return [...prev, ...lead, userItem, ...readItems];
        });
    };

    const rotateSession = async (): Promise<void> => {
        const state = stateRef.current;
        if (!state) return;
        const oldSession = sessionRef.current;
        const newSession = await openSession(state.projectId);
        sessionRef.current = newSession;
        state.sessionId = newSession.sessionId;
        if (oldSession) {
            destroyBackgroundManager(oldSession.sessionId);
            destroyBackgroundSubagentManager(oldSession.sessionId);
            destroyMonitorManager(oldSession.sessionId);
            cancelScheduledWakeup(oldSession.sessionId);
            await oldSession.close().catch(() => {});
        }
        state.history = [];
        state.sessionRules = [];
        state.denialTrail = null;
        state.compactedThisTurn = false;
        state.ghostWaitFiredThisPrompt = false;
        resetShapingFlags(state);
        setItems([]);
        setCommittedCount(0);
        setError(null);
        setUsedTokens(0);
        setSessionCost(NO_COST);
        setBgTaskCount(0);
        setMonitorCount(0);
        titleGeneratedRef.current = false;
        resetTerminalTitle();
        bumpChatKey();
        // Items already promoted to <Static> live in terminal scrollback,
        // outside React's tree — clearing items state alone won't reclaim
        // those rows. ESC[2J clears the visible screen, ESC[3J the scrollback.
        process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
        refreshHome(state.projectId);
    };

    // Fire-and-forget: generate a 2-5 word session title from the first user
    // message using a small/cheap model on the active provider, persist it as
    // a session.title event, and push it to the terminal/tmux pane.
    // Failures (no cheap model registered, network blip, model refused) are
    // swallowed silently — the session falls back to its first-message
    // preview in the resume picker.
    const triggerTitleGeneration = (userPrompt: string): void => {
        if (titleGeneratedRef.current) return;
        const provider = providerRef.current;
        const session = sessionRef.current;
        const state = stateRef.current;
        if (!provider || !session || !state) return;
        const target = resolveTitleCall(cfgRef.current, provider);
        if (!target) return;
        titleGeneratedRef.current = true;
        void (async () => {
            try {
                const title = await generateSessionTitle({
                    provider: target.provider,
                    model: target.model,
                    userPrompt,
                    sessionId: state.sessionId,
                    projectId: state.projectId,
                });
                if (!title) {
                    titleGeneratedRef.current = false;
                    return;
                }
                if (sessionRef.current === session) {
                    await recordSessionTitle({ session, title });
                    writeTerminalTitle(title);
                }
            } catch {
                titleGeneratedRef.current = false;
            }
        })();
    };

    // Fire-and-forget prediction of the user's next prompt, shown as ghost text
    // in the empty input. Routed through resolveInternalCall so it runs on
    // config.cheapModel when one is set. Every failure is silent — a suggestion
    // that doesn't arrive is simply a suggestion the user never sees.
    const triggerSuggestion = (chainFailed: boolean): void => {
        const state = stateRef.current;
        const provider = providerRef.current;
        if (!state || !provider) return;
        const lastUserPrompt = lastRoleText(state.history, "user");
        const gate = shouldGenerateSuggestion({
            enabled: cfgRef.current.suggestions?.enabled === true,
            chainFailed,
            streaming: streamingRef.current,
            showing: suggestionRef.current.text !== null,
            lastUserPrompt,
        });
        if (!gate) return;
        void generateSuggestion({
            config: cfgRef.current,
            activeProvider: provider,
            activeModel: state.activeModel ?? cfgRef.current.defaultModel.model,
            lastUserPrompt,
            lastAssistantText: lastRoleText(state.history, "assistant"),
            sessionId: state.sessionId,
            projectId: state.projectId,
        })
            .then((text) => {
                if (text === null || streamingRef.current) return;
                dispatchSuggestion({ type: "show", text });
            })
            .catch(() => {});
    };

    // Resume an existing session: replay its JSONL into history, swap the
    // session handle to append-mode against the same file, and rebuild the
    // chat view. Permissions are NOT restored — the user re-prompts on the
    // first state-modifying call (PERMISSIONS.md hard rule).
    const loadSession = async (sessionId: string): Promise<void> => {
        const state = stateRef.current;
        if (!state) throw new Error("session not ready");
        const summaries = await listProjectSessions(state.projectId);
        const summary = summaries.find((s) => s.sessionId === sessionId);
        if (!summary) throw new Error(`session not found: ${sessionId}`);

        const replayed = await replaySessionFile(summary.path);
        const newSession = await openExistingSession(state.projectId, sessionId);
        const oldSession = sessionRef.current;
        sessionRef.current = newSession;
        state.sessionId = newSession.sessionId;
        if (oldSession) await oldSession.close().catch(() => {});

        state.history = [...(replayed.history as Message[])];
        state.sessionRules = restoredSessionRules(cfgRef.current, replayed.sessionRules);
        state.denialTrail = null;
        state.compactedThisTurn = false;
        state.ghostWaitFiredThisPrompt = false;
        resetShapingFlags(state);
        // Resume globalTurnIndex from the highest one observed in the JSONL
        // so post-resume edits don't collide with already-written checkpoints.
        state.globalTurnIndex = replayed.maxGlobalTurnIndex;
        if (replayed.mode) {
            state.mode = replayed.mode;
            setMode(replayed.mode);
        }

        const replayItems = buildItemsFromReplay(replayed);
        // Clear BEFORE queueing the state updates. Ink's <Static> writes items
        // to terminal scrollback as React commits them — if we clear afterwards,
        // we wipe the scrollback Ink just emitted, but Ink's internal
        // "already-rendered" state still claims those items were sent. Result:
        // Static refuses to re-emit on subsequent renders and the user sees
        // only the trailing system message ("Session resumed.").
        process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
        bumpChatKey();
        setItems(replayItems);
        setCommittedCount(replayItems.length);
        setError(null);
        setUsedTokens(estimateTokens(state.history));
        setSessionCost(NO_COST);
        const restoredTitle =
            replayed.title === null
                ? ""
                : resolveTitle(replayed.title, replayed.prompts[0]?.preview ?? "");
        if (restoredTitle.length > 0) {
            titleGeneratedRef.current = true;
            writeTerminalTitle(restoredTitle);
        } else {
            titleGeneratedRef.current = false;
            resetTerminalTitle();
        }
    };

    const buildResumeOptions = (
        summaries: readonly SessionSummary[],
    ): readonly { id: string; label: string; description: string }[] =>
        summaries.map((s) => {
            const stamp = s.modifiedAt.slice(0, 16).replace("T", " ");
            const headline =
                s.title === null ? `${s.userMessageCount} msg` : resolveTitle(s.title, s.preview);
            return {
                id: s.sessionId,
                label: `${stamp} · ${headline}`,
                description: s.preview || "(no preview)",
            };
        });

    const runResumePicker = async (): Promise<string | null> => {
        const state = stateRef.current;
        if (!state) return null;
        const summaries = await listProjectSessions(state.projectId);
        if (summaries.length === 0) {
            addSystemMessage("No previous sessions to resume.");
            return null;
        }
        return await pick({
            title: "Resume session",
            options: buildResumeOptions(summaries),
        });
    };

    const runRewindFlow = async (): Promise<boolean> => {
        const state = stateRef.current;
        const session = sessionRef.current;
        if (!state || !session) return false;
        const replayed = await replaySessionFile(session.path);
        if (replayed.prompts.length === 0) {
            addSystemMessage("No earlier prompts to rewind to.");
            return false;
        }
        const options = replayed.prompts.map((p) => ({
            id: String(p.ordinal),
            label: `${p.ts.slice(0, 16).replace("T", " ")} · prompt ${p.ordinal + 1}`,
            description: p.preview || "(no preview)",
        }));
        const choice = await pick({ title: "Rewind to before…", options });
        if (!choice) return false;
        const ordinal = Number.parseInt(choice, 10);
        const target = replayed.prompts[ordinal];
        if (!target) return false;

        await rewindToTurn(state.projectId, state.sessionId, target.firstTurnGlobalIdx);
        await session.appendEvent({
            type: "rewind",
            upToPrompt: target.ordinal,
            firstTurnGlobalIdx: target.firstTurnGlobalIdx,
        });

        // Truncate in-memory state to before the chosen prompt's user message.
        state.history = state.history.slice(0, target.historyIdx);
        state.sessionRules = [];
        state.denialTrail = null;
        state.compactedThisTurn = false;
        state.ghostWaitFiredThisPrompt = false;
        resetShapingFlags(state);

        // Replace UI items with the post-truncation projection. Easiest path:
        // re-replay the JSONL (which now has the rewind marker we just wrote)
        // and rebuild items from scratch.
        const after = await replaySessionFile(session.path);
        // Grants made under a rewound prompt are gone from the re-replay, so the
        // in-memory set is rebuilt from it rather than kept.
        state.sessionRules = restoredSessionRules(cfgRef.current, after.sessionRules);
        const newItems = buildItemsFromReplay(after);
        // Clear before queueing state updates — see loadSession for why.
        process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
        bumpChatKey();
        setItems(newItems);
        setCommittedCount(newItems.length);
        setError(null);
        setUsedTokens(estimateTokens(state.history));
        return true;
    };

    const askForKey = (payload: KeyPromptPayload): Promise<string | null> => {
        reportStatus({ state: "blocked", kind: "auth", msg: payload.title });
        return new Promise<string | null>((resolve) => {
            setPendingKeyPrompt({
                payload,
                respond: (key) => {
                    setPendingKeyPrompt(null);
                    reportStatus({ state: "idle" });
                    resolve(key);
                },
            });
        });
    };

    // Every config write that isn't the user explicitly picking a model goes
    // through here, so a run-only --model/--provider can never reach disk.
    const persistConfig = async (next: Config): Promise<void> => {
        await saveConfig(withPersistedModel(next, persistedModel ?? null));
    };

    const switchProvider = async (nextId: string): Promise<void> => {
        const state = stateRef.current;
        if (!state) throw new Error("session not ready");
        // dario is a local daemon, not a key: it has its own consent flow and
        // its own failure message, so it must not fall through to "key required".
        let darioNote: string | undefined;
        if (nextId === DARIO_PROVIDER_ID || nextId === DARIO_OPENAI_PROVIDER_ID) {
            const ready = await ensureDarioReady(
                { pick, addSystemMessage, streamOutput, suspendTty },
                undefined,
                cfgRef.current.providers[nextId]?.baseUrl,
                nextId === DARIO_PROVIDER_ID ? "claude" : "chatgpt",
            );
            if (!ready.ok) throw new Error(ready.error ?? "dario setup cancelled");
            darioNote = ready.note;
        }
        const built = await tryBuildProvider({
            cfg: cfgRef.current,
            providerId: nextId,
            askForKey,
            persistConfig,
        });
        if (!built) {
            // Cancellation routes through /provider's try/catch, which surfaces
            // the message in the red error bar — visually consistent with other
            // slash-command failures.
            throw new Error(`API key required for ${nextId}; switch cancelled`);
        }
        cfgRef.current = built.cfg;
        const nextModelInfo = defaultModelFor(nextId);
        const nextModel = nextModelInfo?.id ?? built.cfg.defaultModel.model;
        let nextWindow = state.contextWindow;
        try {
            nextWindow = await built.provider.getContextSize(nextModel);
        } catch {
            // Keep prior window on failure — getContextSize already falls back internally.
        }
        providerRef.current = built.provider;
        // Provider switches always cross model-version boundaries; strip
        // reasoning_details unconditionally (same rationale as switchModel).
        const stripped = stripAllReasoningDetails(state.history);
        if (stripped !== state.history) {
            state.history.length = 0;
            state.history.push(...stripped);
        }
        clearPinnedUpstreams(state);
        state.activeModel = nextModel;
        state.contextWindow = nextWindow;
        setProviderId(nextId);
        setModelState(nextModel);
        setContextWindow(nextWindow);
        const nextCfg: Config = {
            ...built.cfg,
            defaultProvider: nextId,
            defaultModel: {
                ...built.cfg.defaultModel,
                provider: nextId,
                model: nextModel,
            },
        };
        cfgRef.current = nextCfg;
        await saveConfig(nextCfg);
        if (darioNote !== undefined) addSystemMessage(darioNote);
    };

    const switchModel = async (nextModel: string): Promise<void> => {
        const state = stateRef.current;
        const provider = providerRef.current;
        if (!state || !provider) throw new Error("session not ready");
        let nextWindow = state.contextWindow;
        try {
            nextWindow = await provider.getContextSize(nextModel);
        } catch {
            // Keep prior window on failure.
        }
        const priorModel = state.activeModel ?? cfgRef.current.defaultModel.model;
        if (priorModel !== nextModel) {
            // Signatures and encrypted reasoning blobs are model-version-bound;
            // sending them into a different model produces cryptic 400s
            // (Anthropic "Invalid signature in thinking block", etc).
            const stripped = stripAllReasoningDetails(state.history);
            if (stripped !== state.history) {
                state.history.length = 0;
                state.history.push(...stripped);
            }
            clearPinnedUpstreams(state);
        }
        state.activeModel = nextModel;
        state.contextWindow = nextWindow;
        setModelState(nextModel);
        setContextWindow(nextWindow);
        const nextCfg: Config = {
            ...cfgRef.current,
            defaultModel: {
                ...cfgRef.current.defaultModel,
                provider: providerId,
                model: nextModel,
            },
        };
        cfgRef.current = nextCfg;
        await saveConfig(nextCfg);
    };

    const pick = (payload: PickerPayload): Promise<string | null> => {
        return new Promise<string | null>((resolve) => {
            setPendingPicker({
                payload,
                respond: (id) => {
                    setPendingPicker(null);
                    resolve(id);
                },
            });
        });
    };

    const editConfig = (rows: readonly ConfigRow[]): Promise<readonly ConfigEdit[] | null> => {
        return new Promise<readonly ConfigEdit[] | null>((resolve) => {
            setPendingConfigEditor({
                rows,
                respond: (edits) => {
                    setPendingConfigEditor(null);
                    resolve(edits);
                },
            });
        });
    };

    // Re-reading beats patching cfgRef by hand: the merge happens against the
    // file, so the live config is exactly what the next launch will load.
    const saveConfigEdits = async (edits: readonly ConfigEdit[]): Promise<void> => {
        await applyConfigEdits(edits);
        const { config: fresh } = await loadConfig();
        cfgRef.current = fresh;
    };

    // The banner is an offer, not a gate — this only runs when the user asks
    // for the chooser, and only an explicit "install" installs anything. Esc,
    // "not now" and simply typing all leave the machine untouched.
    const openLspOffer = async (offer: InstallOffer): Promise<void> => {
        const choice = await pick({
            title: `Install a language server for ${offer.displayName}?`,
            options: [
                { id: "install", label: "Install now", description: offer.command },
                { id: "later", label: "Not now", description: "may be offered again next session" },
                {
                    id: "never",
                    label: `Never for ${offer.language}`,
                    description: "remembered across sessions; /lsp install undoes it",
                },
            ],
            initialId: "later",
        });
        setLspOffer(null);
        if (choice === "never") {
            recordDecline(offer.language);
            addSystemMessage(
                `Ye will not offer a ${offer.language} language server again. \`/lsp install ${offer.language}\` still works.`,
            );
            return;
        }
        if (choice !== "install") return;
        const result = await runInstall(offer.language, { addSystemMessage, streamOutput });
        if (result.kind === "error") setError(result.message);
    };

    const askAside = async (question: string): Promise<void> => {
        const state = stateRef.current;
        const provider = providerRef.current;
        if (!state || !provider) throw new Error("session not ready");

        const ctrl = new AbortController();
        abortRef.current = ctrl;
        streamingRef.current = true;
        setStreaming(true);
        setStreamingText("");

        let text = "";
        let flush: ReturnType<typeof setTimeout> | null = null;
        const scheduleFlush = (): void => {
            if (flush !== null) return;
            flush = setTimeout(() => {
                flush = null;
                setStreamingText(text);
            }, 16);
        };

        try {
            const answer = await runAside({
                state,
                provider,
                config: cfgRef.current,
                model: state.activeModel ?? cfgRef.current.defaultModel.model,
                question,
                signal: ctrl.signal,
                onDelta: (delta) => {
                    text += delta;
                    scheduleFlush();
                },
            });
            if (answer.length > 0) {
                setItems((prev) => [
                    ...prev,
                    { kind: "message", id: newChatItemId(), role: "assistant", content: answer },
                    {
                        kind: "system",
                        id: newChatItemId(),
                        content: "(off the record — not added to conversation history)",
                    },
                ]);
            }
        } catch (e) {
            if (!ctrl.signal.aborted) throw e;
        } finally {
            if (flush !== null) clearTimeout(flush);
            streamingRef.current = false;
            abortRef.current = null;
            setStreaming(false);
            setStreamingText("");
        }

        // Queued sends only drain at the end of a stream, and an aside holds the
        // same streaming flag — without this they would sit there forever.
        await drainQueue();
    };

    const runSlash = async (text: string): Promise<void> => {
        const parsed = parseSlash(text);
        if (!parsed) return;
        const state = stateRef.current;
        if (!state) {
            setError("session not ready");
            return;
        }
        setItems((prev) => [
            ...prev,
            { kind: "message", id: newChatItemId(), role: "user", content: text },
        ]);
        const ctx: SlashCommandContext = {
            cwd: process.cwd(),
            projectRoot: state.projectRoot,
            projectId: state.projectId,
            sessionId: state.sessionId,
            mode: state.mode,
            providerId,
            model,
            config: cfgRef.current,
            contextWindow: state.contextWindow,
            setMode: (next) => {
                state.mode = next;
                state.denialTrail = null;
                setMode(next);
                sessionRef.current
                    ?.appendEvent({ type: "mode.changed", mode: next })
                    .catch(() => {});
            },
            setProvider: switchProvider,
            setModel: switchModel,
            clearChat: rotateSession,
            resume: async () => {
                const targetId = await runResumePicker();
                if (!targetId) return false;
                await loadSession(targetId);
                return true;
            },
            rewind: runRewindFlow,
            exitApp: exit,
            addSystemMessage,
            streamOutput,
            sendHiddenPrompt,
            getLastAssistantText: () => {
                const history = stateRef.current?.history ?? [];
                for (let i = history.length - 1; i >= 0; i--) {
                    const msg = history[i];
                    if (msg && msg.role === "assistant" && msg.content !== null) {
                        const trimmed = msg.content.trim();
                        if (trimmed.length > 0) return msg.content;
                    }
                }
                return null;
            },
            showContextPanel: async () => {
                const state = stateRef.current;
                if (!state) return false;
                let username: string | undefined;
                try {
                    const u = userInfo().username;
                    if (u.length > 0) username = u;
                } catch {
                    // ignore
                }
                const snapshot = await buildContextSnapshot({
                    state,
                    providerId,
                    model,
                    config: cfgRef.current,
                    skillRegistry: skillRegistryRef.current ?? {
                        all: new Map(),
                        modelInvocable: [],
                        slashBound: [],
                    },
                    ...(username ? { username } : {}),
                });
                setItems((prev) => [...prev, { kind: "context", id: newChatItemId(), snapshot }]);
                return true;
            },
            pick,
            editConfig,
            saveConfigEdits,
            getHistory: () => stateRef.current?.history ?? [],
            getSessionRules: () => stateRef.current?.sessionRules ?? [],
            getBackgroundTaskCount: () => {
                const s = stateRef.current;
                if (!s) return 0;
                return (
                    getBackgroundManager(s.sessionId).runningCount() +
                    getBackgroundSubagentManager(s.sessionId).runningCount()
                );
            },
            compact: async (focus: string) => {
                const s = stateRef.current;
                const p = providerRef.current;
                if (!s || !p) throw new Error("session not ready");
                const result = await runManualCompact({
                    state: s,
                    provider: p,
                    config: cfgRef.current,
                    model: s.activeModel ?? cfgRef.current.defaultModel.model,
                    focus,
                });
                setUsedTokens(estimateTokens(s.history));
                return result;
            },
            askAside,
        };
        const result = await dispatch(parsed, ctx);
        if (result.kind === "error") {
            setError(result.message);
        }
    };

    // `!<command>` runs the command in the local shell, shows the output in the
    // chat, and feeds it to the model as a turn so it can react. Detected in
    // `send` before @-expansion, mirroring the slash short-circuit.
    // Everything queued goes out as one prompt, after a turn, an aside or a `!`
    // command alike. Draining one message per turn made the model answer each
    // in sequence, repeating itself. Each user message still gets its own
    // bubble in the chat; `lead` (a `!` command's output) goes first.
    const drainQueue = async (lead?: string): Promise<boolean> => {
        const queued = queueRef.current;
        queueRef.current = [];
        syncQueueDisplay();
        if (queued.length === 0 && lead === undefined) return false;
        const parts: string[] = lead !== undefined ? [lead] : [];
        const images: ImageRef[] = [];
        for (const q of queued) {
            if (q.kind === "user") {
                appendUserToChat(q.text, q.attachments);
                parts.push(q.expanded);
                images.push(...q.images);
            } else {
                parts.push(q.prompt);
            }
        }
        await sendNow(parts.join("\n\n"), images);
        return true;
    };

    const runBang = async (raw: string): Promise<void> => {
        const state = stateRef.current;
        if (!state) {
            setError("session not ready");
            return;
        }
        const command = raw.trimStart().slice(1).trim();
        if (command.length === 0) return;
        // The command runs as a busy span like a model turn: it renders as a
        // live Bash row, Ctrl+C aborts it, and anything typed meanwhile queues
        // behind it. Without that a slow command (a network `git fetch`)
        // showed nothing, the user typed on, and the output plus the model's
        // reaction to it landed after the next message's reply.
        const id = newChatItemId();
        const ctrl = new AbortController();
        abortRef.current = ctrl;
        streamingRef.current = true;
        setStreaming(true);
        reportStatus({ state: "working", msg: toolStatusLine("Bash", { command }) });
        setItems((prev) => [
            ...prev,
            { kind: "message", id: newChatItemId(), role: "user", content: `! ${command}` },
            { kind: "toolCall", entry: { id, name: "Bash", args: { command }, status: "running" } },
        ]);
        let output: string;
        try {
            output = await runBangCommand(command, state.projectRoot, ctrl.signal);
        } finally {
            streamingRef.current = false;
            abortRef.current = null;
            setStreaming(false);
        }
        const exitOk = /^<bash exit_code="0"/.test(output);
        setItems((prev) =>
            prev.map((item) =>
                item.kind === "toolCall" && item.entry.id === id
                    ? {
                          kind: "toolCall",
                          entry: {
                              ...item.entry,
                              status: exitOk ? "done" : "error",
                              result: exitOk
                                  ? { ok: true, value: output }
                                  : { ok: false, error: output },
                          },
                      }
                    : item,
            ),
        );
        if (ctrl.signal.aborted) {
            // The Ctrl+C handler already posted "(stopped)" or, with a message
            // queued, left the drain to us.
            if (!(await drainQueue())) reportStatus({ state: "idle" });
            return;
        }
        // The output leads, and whatever was typed while the command ran rides
        // in the same prompt, so the model answers both at once.
        await drainQueue(
            `I ran a shell command in the terminal via the \`!\` prefix:\n\n$ ${command}\n\n${output}`,
        );
    };

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const built = await tryBuildProvider({
                    cfg: cfgRef.current,
                    providerId: cfgRef.current.defaultProvider,
                    askForKey,
                    persistConfig,
                });
                if (cancelled) return;
                if (!built) {
                    const env = cfgRef.current.providers[cfgRef.current.defaultProvider]?.apiKeyEnv;
                    setBootError(
                        env
                            ? `API key required. Set $${env} and relaunch, or relaunch to enter one.`
                            : "API key required to start.",
                    );
                    return;
                }
                cfgRef.current = built.cfg;
                const proj = await getProjectId();
                const { state, session } = await createSessionState({
                    provider: built.provider,
                    config: built.cfg,
                    projectId: proj.id,
                    projectRoot: proj.root,
                    modeOverride: modeOnStart ?? undefined,
                });
                if (cancelled) {
                    await session.close();
                    return;
                }
                providerRef.current = built.provider;
                stateRef.current = state;
                sessionRef.current = session;
                setMode(state.mode);
                setContextWindow(state.contextWindow);
                setUsedTokens(estimateTokens(state.history));
                refreshHome(proj.id);

                // One offer, once, at session start — this effect runs on mount
                // only, so /resume, /clear and a rewind can never re-trigger it.
                // Headless exits in cli.tsx before App is rendered, and a
                // non-TTY run is not interactive, so neither can reach it.
                const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
                const offer = pendingOffers(built.cfg, state.projectRoot, { interactive })[0];
                if (offer !== undefined) setLspOffer(offer);

                // SessionStart hook: fire-and-forget after provider + session are ready.
                void runEventHooks(
                    built.cfg.hooks,
                    "SessionStart",
                    { project_dir: state.projectRoot },
                    new AbortController().signal,
                );

                loadFileIndex(state.projectRoot)
                    .then((idx) => {
                        if (!cancelled) setFileIndex(idx);
                    })
                    .catch(() => {});
                loadSkillRegistry({
                    projectRoot: state.projectRoot,
                })
                    .then((registry) => {
                        if (cancelled) return;
                        skillRegistryRef.current = registry;
                        setSkillRegistry(registry, buildSkillToolDescription(registry));
                        setExtraCommands(registry.slashBound.map(skillToSlashCommand));
                    })
                    .catch(() => {});
                loadMarkdownCommands({ projectRoot: state.projectRoot })
                    .then((cmds) => {
                        if (!cancelled) setMarkdownCommands(cmds);
                    })
                    .catch(() => {});

                if (resumeOnStart) {
                    try {
                        const targetId = resumeSessionId
                            ? resumeSessionId
                            : await runResumePicker();
                        if (!cancelled && targetId) await loadSession(targetId);
                    } catch (e) {
                        if (!cancelled) {
                            setError(
                                `resume failed: ${e instanceof Error ? e.message : String(e)}`,
                            );
                        }
                    }
                }
            } catch (e) {
                setBootError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => {
            cancelled = true;
            shutdownBrowser();
            void shutdownMcp();
            const s = sessionRef.current;
            if (s) {
                destroyBackgroundManager(s.sessionId);
                destroyBackgroundSubagentManager(s.sessionId);
                destroyMonitorManager(s.sessionId);
                cancelScheduledWakeup(s.sessionId);
            }
            s?.close().catch(() => {});
        };
        // The config prop never changes for the lifetime of App (cli.tsx mounts
        // once); cfgRef is mutated in place. eslint-disable-next-line is
        // intentional — depending on `config` triggers a remount with the
        // initial config and would lose persisted keys.
    }, [config]);

    useInput((input, key) => {
        if (key.ctrl && input === "c") {
            // Ctrl+C: cancel reverse-search → clear input → abort stream → no-op.
            // Use /exit to quit. Search is checked first because it empties the
            // buffer while active, so currentInput is "" and Ctrl+C would
            // otherwise fall through and abort a live stream.
            if (chatInputRef.current?.isSearching()) {
                chatInputRef.current.cancelSearch();
                return;
            }
            if (currentInput.length > 0) {
                chatInputRef.current?.clear();
                return;
            }
            if (streamingRef.current && abortRef.current) {
                // If the user already queued a follow-up while the model was
                // streaming, treat Ctrl+C as "interrupt and proceed": abort
                // the current turn and let sendNow's finally-path drain the
                // next queued message immediately. Otherwise, clear and post
                // a "(stopped)" marker so the user sees the abort took effect.
                const hasQueued = queueRef.current.length > 0;
                abortRef.current.abort();
                if (hasQueued) {
                    return;
                }
                queueRef.current = [];
                syncQueueDisplay();
                setItems((prev) => [
                    ...prev,
                    { kind: "system", id: newChatItemId(), content: "(stopped)" },
                ]);
            }
            idleCompactRef.current?.abort();
            cancelPendingWakeup();
            return;
        }
        if (key.ctrl && input === "o") {
            setVerbose((v) => !v);
            // Items already in scrollback were emitted at the old verbosity and
            // <Static> never re-renders them. Same repaint the resize handler
            // uses: clear, drop the commit boundary, remount Chat so every item
            // is re-emitted at the new setting.
            if (items.length > 0) {
                process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
                setCommittedCount(0);
                bumpChatKey();
            }
            return;
        }
        if (key.downArrow && subagentView === null && bgTaskCount > 0) {
            setSubagentView("main");
            setTabBarFocused(true);
            return;
        }
        if (
            key.tab &&
            key.shift &&
            stateRef.current &&
            !pendingPrompt &&
            !pendingPicker &&
            !pendingConfigEditor &&
            !pendingUserQuestion &&
            !pendingKeyPrompt
        ) {
            const next = cycleMode(stateRef.current.mode);
            stateRef.current.mode = next;
            stateRef.current.denialTrail = null;
            setMode(next);
            sessionRef.current?.appendEvent({ type: "mode.changed", mode: next }).catch(() => {});
        }
    });

    const sendNow = async (text: string, images: readonly ImageRef[] = []): Promise<void> => {
        idleCompactRef.current?.abort();
        dispatchSuggestion({ type: "send" });
        if (chainStartRef.current === null) {
            chainStartRef.current = Date.now();
            chainFailedRef.current = false;
            chainErrorRef.current = null;
        }
        streamingRef.current = true;
        abortRef.current = new AbortController();
        setStreaming(true);
        setChainActive(true);
        setStreamingText("");
        reportStatus({ state: "working" });

        let currentText = "";
        // The start of the newest text block, for the done status.
        let lastReply = "";
        let pendingFlush: ReturnType<typeof setTimeout> | null = null;

        // Coalesce token deltas to one render per frame (~16ms). Prevents the
        // render storm where every streamed token re-rendered the whole tree.
        const scheduleStreamFlush = (): void => {
            if (pendingFlush !== null) return;
            pendingFlush = setTimeout(() => {
                pendingFlush = null;
                setStreamingText(currentText);
            }, 16);
        };

        const cancelPendingFlush = (): void => {
            if (pendingFlush !== null) {
                clearTimeout(pendingFlush);
                pendingFlush = null;
            }
        };

        // True once a paragraph of the current text block is in scrollback.
        let blockCommitted = false;

        const pushAssistantText = (content: string, continues: boolean): void => {
            if (!continues) lastReply = content;
            setItems((prev) => [
                ...prev,
                {
                    kind: "message",
                    id: newChatItemId(),
                    role: "assistant",
                    content,
                    ...(continues ? { continues: true as const } : {}),
                },
            ]);
        };

        // Promote streaming text to a scrollback message item at the genuine
        // end of a text block — model.toolCall or turn.end — never on a
        // mid-stream timer. computeDynamicStart treats assistant messages as
        // committed-eligible the instant they appear in items, and Ink's
        // <Static> is append-only, so a commit before the text is done would
        // freeze a half-written row in scrollback.
        const commitText = (): void => {
            cancelPendingFlush();
            if (currentText.length === 0 && !blockCommitted) return;
            const committed = currentText.replace(/\s+$/, "");
            const continues = blockCommitted;
            currentText = "";
            blockCommitted = false;
            setStreamingText("");
            setStreamingContinues(false);
            if (committed.length === 0) return;
            pushAssistantText(committed, continues);
        };

        // Paragraphs above the last blank line can no longer change, so they
        // go to scrollback as they finish. Held back until the block ends, a
        // long reply grew the live region past the terminal height, and Ink's
        // fallback for that case left a stale copy of it above the real one.
        const commitFinishedParagraphs = (): void => {
            const { done, rest } = splitFinished(currentText);
            if (done.length === 0) return;
            const continues = blockCommitted;
            currentText = rest;
            blockCommitted = true;
            cancelPendingFlush();
            setStreamingText(rest);
            setStreamingContinues(true);
            pushAssistantText(done, continues);
        };

        // Reasoning ("thinking") accumulator. Mirrors the text accumulator but
        // owns a live ChatItem that we mutate in place via setItems map. When
        // the model starts emitting visible text or a tool_call we finalize
        // the item to status "done" so it collapses to a one-liner above the
        // streaming text.
        let liveThinking: { id: string; content: string; startedAt: number } | null = null;
        let pendingThinkingFlush: ReturnType<typeof setTimeout> | null = null;

        const scheduleThinkingFlush = (): void => {
            if (pendingThinkingFlush !== null) return;
            pendingThinkingFlush = setTimeout(() => {
                pendingThinkingFlush = null;
                if (!liveThinking) return;
                const { id, content } = liveThinking;
                setItems((prev) =>
                    prev.map((item) =>
                        item.kind === "thinking" && item.id === id ? { ...item, content } : item,
                    ),
                );
            }, 16);
        };

        const cancelThinkingFlush = (): void => {
            if (pendingThinkingFlush !== null) {
                clearTimeout(pendingThinkingFlush);
                pendingThinkingFlush = null;
            }
        };

        const finalizeThinking = (): void => {
            cancelThinkingFlush();
            if (!liveThinking) return;
            const { id, content, startedAt } = liveThinking;
            const elapsedMs = Date.now() - startedAt;
            liveThinking = null;
            setItems((prev) =>
                prev.map((item) =>
                    item.kind === "thinking" && item.id === id
                        ? { ...item, content, status: "done", elapsedMs }
                        : item,
                ),
            );
        };

        try {
            const stream = queryLoop({
                provider: providerRef.current!,
                config: cfgRef.current,
                state: stateRef.current!,
                session: sessionRef.current!,
                userPrompt: text,
                images,
                signal: abortRef.current.signal,
            });

            for await (const evt of stream) {
                switch (evt.type) {
                    case "turn.start": {
                        noticesRef.current = NO_NOTICES;
                        streamingRef.current = true;
                        setStreaming(true);
                        reportStatus({ state: "working" });
                        break;
                    }
                    case "shaper.applied": {
                        addSystemMessage(formatShaperNotice(evt));
                        break;
                    }
                    case "recovery.retry": {
                        const step = reduceRetryNotice(
                            noticesRef.current,
                            evt,
                            retryLimits(cfgRef.current),
                        );
                        noticesRef.current = step.state;
                        if (step.line !== null) addSystemMessage(step.line);
                        if (evt.kind === "refusal" || evt.kind === "output_limit") {
                            // Half-streamed tool calls from a declining or cut-off
                            // reply never run; drop their placeholder rows.
                            setItems((prev) =>
                                prev.filter(
                                    (it) =>
                                        !(
                                            it.kind === "toolCall" &&
                                            it.entry.status === "running" &&
                                            typeof it.entry.args === "object" &&
                                            it.entry.args !== null &&
                                            Object.keys(it.entry.args).length === 0
                                        ),
                                ),
                            );
                        }
                        break;
                    }
                    case "model.reasoning": {
                        if (!liveThinking) {
                            const id = newChatItemId();
                            const startedAt = Date.now();
                            liveThinking = { id, content: "", startedAt };
                            setItems((prev) => [
                                ...prev,
                                {
                                    kind: "thinking",
                                    id,
                                    content: "",
                                    status: "live",
                                    startedAt,
                                },
                            ]);
                        }
                        liveThinking.content += evt.delta;
                        scheduleThinkingFlush();
                        break;
                    }
                    case "model.text": {
                        finalizeThinking();
                        currentText += evt.delta;
                        if (blockCommitted) currentText = dropLeadingBlankLines(currentText);
                        if (evt.delta.includes("\n")) commitFinishedParagraphs();
                        scheduleStreamFlush();
                        break;
                    }
                    case "model.toolCall.starting": {
                        finalizeThinking();
                        commitText();
                        const entry: ToolCallEntry = {
                            id: evt.id,
                            name: evt.name,
                            args: {},
                            status: "running",
                        };
                        setItems((prev) => [...prev, { kind: "toolCall", entry }]);
                        break;
                    }
                    case "model.toolCall": {
                        finalizeThinking();
                        commitText();
                        const entry: ToolCallEntry = {
                            id: evt.id,
                            name: evt.name,
                            args: evt.args,
                            status: "running",
                        };
                        reportStatus({ state: "working", msg: toolStatusLine(evt.name, evt.args) });
                        setItems((prev) => {
                            const existingIdx = prev.findIndex(
                                (item) => item.kind === "toolCall" && item.entry.id === evt.id,
                            );
                            if (existingIdx >= 0) {
                                const copy = [...prev];
                                copy[existingIdx] = { kind: "toolCall", entry };
                                return copy;
                            }
                            return [...prev, { kind: "toolCall", entry }];
                        });
                        break;
                    }
                    case "model.usage": {
                        const dCost = evt.usage.costUsd ?? 0;
                        setSessionCost((prev) => ({
                            usd: prev.usd + dCost,
                            apiEquivalentUsd: prev.apiEquivalentUsd + dCost,
                        }));
                        break;
                    }
                    case "tool.end": {
                        setItems((prev) =>
                            prev.map((item) => {
                                if (item.kind !== "toolCall") return item;
                                if (item.entry.id !== evt.id) return item;
                                return {
                                    kind: "toolCall",
                                    entry: {
                                        ...item.entry,
                                        status: evt.result.ok ? "done" : "error",
                                        result: evt.result,
                                        ...(evt.refusal !== undefined
                                            ? { refusal: evt.refusal }
                                            : {}),
                                    },
                                };
                            }),
                        );
                        break;
                    }
                    case "tool.progress": {
                        setItems((prev) =>
                            prev.map((item) => {
                                if (item.kind !== "toolCall") return item;
                                if (item.entry.id !== evt.id) return item;
                                return {
                                    kind: "toolCall",
                                    entry: { ...item.entry, progress: evt.lines },
                                };
                            }),
                        );
                        break;
                    }
                    case "permission.prompt": {
                        const promptedId = evt.payload.toolCall.id;
                        setItems((prev) =>
                            prev.map((item) =>
                                item.kind === "toolCall" && item.entry.id === promptedId
                                    ? { kind: "toolCall", entry: { ...item.entry, prompted: true } }
                                    : item,
                            ),
                        );
                        reportStatus({
                            state: "blocked",
                            kind: "permission",
                            msg: permissionStatusLine(evt.payload),
                        });
                        await new Promise<void>((resolve) => {
                            setPendingPrompt({
                                payload: evt.payload,
                                respond: (decision) => {
                                    evt.respond(applyPromptDecision(evt.payload, decision));
                                    setPendingPrompt(null);
                                    reportStatus({ state: "working" });
                                    resolve();
                                },
                            });
                        });
                        break;
                    }
                    case "userQuestion.prompt": {
                        reportStatus({
                            state: "blocked",
                            kind: "question",
                            msg: evt.payload.question,
                        });
                        await new Promise<void>((resolve) => {
                            setPendingUserQuestion({
                                payload: evt.payload,
                                respond: (answer) => {
                                    evt.respond(answer);
                                    setPendingUserQuestion(null);
                                    reportStatus({ state: "working" });
                                    resolve();
                                },
                            });
                        });
                        break;
                    }
                    case "mode.changed": {
                        setMode(evt.mode as PermissionMode);
                        break;
                    }
                    case "turn.end": {
                        finalizeThinking();
                        commitText();
                        // Clear streaming between turns so the generic Thinking
                        // spinner doesn't render during inter-turn gaps (especially
                        // during ghost-wait suppression, which can take 15-30s).
                        streamingRef.current = false;
                        setStreaming(false);
                        const summary = flushNotices(noticesRef.current);
                        noticesRef.current = NO_NOTICES;
                        if (summary.length > 0) addSystemMessage(summary.join("\n"));
                        if (evt.error || evt.stopReason === "user_cancel") {
                            if (evt.error) {
                                setError(evt.error.message);
                                chainErrorRef.current = evt.error.message;
                            }
                            chainFailedRef.current = true;
                        }
                        if (evt.message) {
                            setItems((prev) => [
                                ...prev,
                                {
                                    kind: "system",
                                    id: newChatItemId(),
                                    content: evt.message ?? "",
                                },
                            ]);
                        }
                        // Usage records use SessionState.sessionId; read the
                        // same identifier here so a session switch can never
                        // make the live register point at an empty ledger.
                        const sessionId = stateRef.current?.sessionId;
                        if (sessionId) {
                            void loadSessionUsage(sessionId)
                                .then((usage) =>
                                    setSessionCost({
                                        usd: usage.totals.costUsd,
                                        apiEquivalentUsd: usage.apiEquivalentUsd,
                                    }),
                                )
                                .catch(() => {});
                        }
                        refreshPlanRef.current(true);
                        const git = stateRef.current?.gitInfo;
                        if (git !== undefined) setGitInfo(git);
                        break;
                    }
                }
            }
        } catch (e) {
            const aborted = abortRef.current?.signal.aborted === true;
            if (!aborted) {
                const message = e instanceof Error ? e.message : String(e);
                setError(message);
                chainErrorRef.current = message;
            }
            chainFailedRef.current = true;
        } finally {
            finalizeThinking();
            commitText();
            streamingRef.current = false;
            abortRef.current = null;
            setStreaming(false);
            setChainActive(false);
            setStreamingText("");
            if (stateRef.current) {
                setUsedTokens(estimateTokens(stateRef.current.history));
            }
            refreshBgCount();
        }

        // Drain the next queued message, if any. User messages are flushed to
        // the chat history at this point — that's the moment they "actually
        // send", and they should appear in scrollback in the right slot
        // relative to the streaming output that follows.
        if (await drainQueue()) return;

        // Chain complete — true hand-off back to the user. Post the elapsed
        // time only on the clean path (no aborts, errors, or turn.end errors).
        const startedAt = chainStartRef.current;
        const failed = chainFailedRef.current;
        const chainError = chainErrorRef.current;
        chainStartRef.current = null;
        chainFailedRef.current = false;
        chainErrorRef.current = null;

        // Work still running in the background will wake the chain again, so
        // that is not the end yet: done fires once, when nothing is left.
        const sessionId = stateRef.current?.sessionId;
        if (chainError !== null) reportStatus({ state: "error", msg: chainError });
        else if (failed) reportStatus({ state: "idle" });
        else if (sessionId !== undefined && anyBackgroundRunning(sessionId)) {
            reportStatus({ state: "working", msg: "Waiting on background work" });
        } else reportStatus({ state: "done", msg: replyStatusLine(lastReply) });

        // Stop hook: fire-and-forget after the agent finishes responding.
        if (!failed) {
            void runEventHooks(
                cfgRef.current.hooks,
                "Stop",
                { project_dir: stateRef.current!.projectRoot },
                new AbortController().signal,
            );
        }

        if (!failed && startedAt !== null) {
            const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
            if (elapsedSec >= 1) {
                setItems((prev) => [
                    ...prev,
                    {
                        kind: "system",
                        id: newChatItemId(),
                        content: `Worked for ${formatElapsed(elapsedSec)}`,
                    },
                ]);
            }
        }

        triggerSuggestion(failed);

        await armBackgroundWakeup();
    };

    const cancelPendingWakeup = (): void => {
        const s = stateRef.current;
        if (!s) return;
        const cancelled = cancelScheduledWakeup(s.sessionId);
        if (cancelled === undefined) return;
        addSystemMessage(`(scheduled wakeup cancelled — ${cancelled.reason})`);
        // The race was armed on the wakeup alone; with it gone nothing would
        // ever resolve it, and an armed waiter blocks the next one.
        if (!anyBackgroundRunning(s.sessionId)) {
            bgWakeupRef.current?.abort();
            bgWakeupRef.current = null;
            if (!streamingRef.current) reportStatus({ state: "idle" });
        }
    };

    // Proactive background wakeup: if any bash task, subagent, monitor or
    // scheduled wakeup is still pending, wait for whichever finishes FIRST and
    // auto-trigger a new turn so the model sees the notification without the
    // user having to send a message. One raced wait, not one per kind — waiting
    // on bash first would hold a finished subagent's summary hostage to an
    // unrelated build. Armed at chain end, and again whenever the user resumes a
    // finished subagent from its transcript while the chat is idle.
    const armBackgroundWakeup = async (): Promise<void> => {
        const s = stateRef.current;
        if (!s || bgWakeupRef.current !== null || streamingRef.current) return;
        const sessionId = s.sessionId;
        if (!anyBackgroundRunning(sessionId)) return;
        const ctrl = new AbortController();
        bgWakeupRef.current = ctrl;
        try {
            const kind = await waitForAnyBackgroundCompletion(sessionId, ctrl.signal);
            refreshBgCount();
            if (!ctrl.signal.aborted) {
                bgWakeupRef.current = null;
                await sendNow(WAKEUP_REMINDERS[kind]);
            }
        } catch {
            // Aborted — user sent a message, normal flow takes over.
        } finally {
            if (bgWakeupRef.current === ctrl) bgWakeupRef.current = null;
        }
    };

    const send = async (text: string): Promise<void> => {
        if (!stateRef.current || !sessionRef.current || !providerRef.current) {
            setError("session not ready");
            return;
        }
        setError(null);
        dispatchSuggestion({ type: "send" });
        recordHistory(text);
        // Taken before any branch, so a slash or `!` command still empties the
        // draft rather than leaving its images for the next prompt.
        const pasted = await takeDraftImages(imageDraftRef.current, text);
        for (const e of pasted.errors) addSystemMessage(`${e} (not sent)`);

        // Abort any pending background-task wakeup — user input takes priority.
        bgWakeupRef.current?.abort();
        bgWakeupRef.current = null;

        if (parseSlash(text)) {
            await runSlash(text);
            // The abort above disarmed the waiter; a slash command must not end
            // a pending ScheduleWakeup or strand a running subagent's auto-wake.
            void armBackgroundWakeup();
            return;
        }

        // A prompt from the user ends a self-paced loop; a slash command does
        // not, so /status and /monitors can still show the pending wakeup.
        cancelPendingWakeup();

        if (text.trimStart().startsWith("!")) {
            await runBang(text);
            return;
        }

        // First visible user prompt of a fresh session → kick off title gen
        // in the background. Independent of @-expansion: we want the title to
        // reflect the user's intent, not the resolved file dump.
        triggerTitleGeneration(text);

        // Resolve any `@<path>` tokens against the project root and append the
        // file/folder content to the prompt the model sees. The chat UI keeps
        // the original `@path` text — only the LLM-bound prompt is expanded.
        // Each successfully resolved attachment also gets a synthetic `Read`
        // tool-call line so the transcript shows the action that just happened.
        let expanded = text;
        let attachments: readonly ExpandedAttachment[] = [];
        try {
            const result = await expandMentions(text, stateRef.current.projectRoot);
            expanded = result.text;
            attachments = result.attachments;
            for (const r of result.reads) {
                stateRef.current.turnState.readFiles.set(r.abs, { hash: r.hash });
            }
        } catch {}

        // UserPromptSubmit hook: may inject context into the model-bound prompt.
        const promptHook = await runEventHooks(
            cfgRef.current.hooks,
            "UserPromptSubmit",
            { prompt: text, project_dir: stateRef.current.projectRoot },
            new AbortController().signal,
        );
        if (promptHook.blocked) {
            setError(promptHook.reason ?? "UserPromptSubmit hook blocked");
            return;
        }
        if (promptHook.context && promptHook.context.length > 0) {
            expanded = `${promptHook.context}\n\n${expanded}`;
        }

        if (streamingRef.current) {
            // Hold the message out of `items` until it's actually drained —
            // otherwise streaming output below it would push it up the
            // scrollback. The pinned panel above the input shows it instead.
            queueRef.current.push({
                kind: "user",
                id: newChatItemId(),
                text,
                expanded,
                attachments,
                images: pasted.images,
            });
            syncQueueDisplay();
            return;
        }

        appendUserToChat(text, attachments);
        await sendNow(expanded, pasted.images);
    };

    const sendHiddenPrompt = (prompt: string): void => {
        if (!stateRef.current || !sessionRef.current || !providerRef.current) {
            setError("session not ready");
            return;
        }
        if (streamingRef.current) {
            queueRef.current.push({ kind: "hidden", prompt });
            syncQueueDisplay();
            return;
        }
        void sendNow(prompt);
    };

    const activeMention = useMemo(
        () => findActiveMention(currentInput, currentCursor),
        [currentInput, currentCursor],
    );
    const mentionEnabled = activeMention !== null && dismissedMentionQuery !== activeMention.query;

    // Refresh the file index whenever the picker opens, so files created since
    // boot (by the user or the model) appear without a restart. The cached
    // index is shown immediately; ripgrep runs in the background and updates
    // state when it returns. A short TTL coalesces rapid open/close cycles.
    useEffect(() => {
        if (!mentionEnabled) return;
        const root = stateRef.current?.projectRoot;
        if (root === undefined) return;
        let cancelled = false;
        void loadFileIndex(root, { maxAgeMs: 1500 })
            .then((idx) => {
                if (!cancelled) setFileIndex(idx);
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [mentionEnabled]);

    // Idle compaction: the timer restarts on every keystroke and every chain,
    // so it only fires after the full idle window with an empty input. Typing
    // or a background wakeup (sendNow) aborts a run in flight, and an aborted
    // run leaves history untouched.
    const compactWhileIdle = async (): Promise<void> => {
        const s = stateRef.current;
        const p = providerRef.current;
        if (!s || !p || streamingRef.current || idleCompactRef.current !== null) return;
        const ctrl = new AbortController();
        idleCompactRef.current = ctrl;
        try {
            const result = await runIdleCompact({
                state: s,
                provider: p,
                config: cfgRef.current,
                model: s.activeModel ?? cfgRef.current.defaultModel.model,
                signal: ctrl.signal,
            });
            if (result?.status === "compacted" && !ctrl.signal.aborted) {
                const delay =
                    idleCompactDelayMs(
                        cfgRef.current,
                        p.id,
                        s.activeModel ?? cfgRef.current.defaultModel.model,
                    ) ?? 0;
                addSystemMessage(
                    formatIdleCompactNotice(
                        result.beforeTokens - result.afterTokens,
                        Math.round(delay / 60_000),
                    ),
                );
                setUsedTokens(estimateTokens(s.history));
            }
        } catch {
            // Aborted, or the summary call failed: either way nothing was replaced.
        } finally {
            if (idleCompactRef.current === ctrl) idleCompactRef.current = null;
        }
    };

    useEffect(() => {
        if (streaming) return;
        if (currentInput.length > 0) {
            idleCompactRef.current?.abort();
            return;
        }
        const delay = idleCompactDelayMs(
            cfgRef.current,
            providerRef.current?.id ?? cfgRef.current.defaultModel.provider,
            stateRef.current?.activeModel ?? cfgRef.current.defaultModel.model,
        );
        if (delay === null) return;
        const timer = setTimeout(() => void compactWhileIdle(), delay);
        timer.unref?.();
        return () => clearTimeout(timer);
    }, [streaming, currentInput]);

    const mentionMatches: readonly MentionOption[] = useMemo(() => {
        if (!mentionEnabled || activeMention === null || fileIndex.length === 0) return [];
        return matchFiles(activeMention.query, fileIndex, 8);
    }, [mentionEnabled, activeMention, fileIndex]);
    const mentionOpen = mentionMatches.length > 0;

    // Reset highlight to the top whenever the active mention's query changes,
    // so a fresh `@x` doesn't inherit a stale row from `@xy`.
    const mentionQueryKey = activeMention?.query ?? null;
    useEffect(() => {
        setMentionActive(0);
    }, [mentionQueryKey]);

    // Clear an Esc-dismissal once the user types past the dismissed query (or
    // leaves the mention entirely).
    useEffect(() => {
        if (dismissedMentionQuery !== null && activeMention?.query !== dismissedMentionQuery) {
            setDismissedMentionQuery(null);
        }
    }, [activeMention?.query, dismissedMentionQuery]);

    // The dismissal key is the whole trimmed buffer: any edit to a slash draft
    // changes the match list, so Esc must stop suppressing the picker there.
    const slashQuery = currentInput.trimStart().startsWith("/") ? currentInput.trimStart() : null;
    const slashMatches: readonly SlashCommand[] = useMemo(
        () => matchCommands(currentInput),
        [currentInput],
    );
    const slashOpen = slashMatches.length > 0 && dismissedSlashQuery !== slashQuery;

    useEffect(() => {
        setSlashActive(0);
    }, [slashQuery]);

    useEffect(() => {
        if (dismissedSlashQuery !== null && dismissedSlashQuery !== slashQuery) {
            setDismissedSlashQuery(null);
        }
    }, [slashQuery, dismissedSlashQuery]);

    const activeEmoji = useMemo(
        () => findActiveEmoji(currentInput, currentCursor),
        [currentInput, currentCursor],
    );
    const emojiQuery = activeEmoji?.query ?? null;
    const emojiEnabled = activeEmoji !== null && dismissedEmojiQuery !== emojiQuery;
    const emojiMatches = useMemo(
        () => (emojiEnabled ? matchEmojis(activeEmoji.query) : []),
        [emojiEnabled, activeEmoji?.query],
    );
    const emojiOpen = emojiMatches.length > 0;

    useEffect(() => {
        setEmojiActive(0);
    }, [emojiQuery]);

    useEffect(() => {
        if (dismissedEmojiQuery !== null && dismissedEmojiQuery !== emojiQuery) {
            setDismissedEmojiQuery(null);
        }
    }, [emojiQuery, dismissedEmojiQuery]);

    useEffect(() => {
        let cancelled = false;
        void refreshUpdateStatus()
            .then((s) => {
                if (!cancelled && s) setUpdateStatus(s);
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, []);

    const handleValueChange = (value: string, cursor: number): void => {
        setCurrentInput(value);
        setCurrentCursor(cursor);
    };
    const handleMentionMove = (delta: 1 | -1): void => {
        if (mentionMatches.length === 0) return;
        setMentionActive((i) => (i + delta + mentionMatches.length) % mentionMatches.length);
    };
    const handleMentionAccept = (): string | null => {
        if (mentionMatches.length === 0) return null;
        const safe = Math.min(Math.max(mentionActive, 0), mentionMatches.length - 1);
        return mentionMatches[safe]?.id ?? null;
    };
    const handleMentionDismiss = (): void => {
        if (activeMention) setDismissedMentionQuery(activeMention.query);
    };
    const handleSlashMove = (delta: 1 | -1): void => {
        if (slashMatches.length === 0) return;
        setSlashActive((i) => (i + delta + slashMatches.length) % slashMatches.length);
    };
    const handleSlashAccept = (): string | null => {
        if (slashMatches.length === 0) return null;
        const safe = Math.min(Math.max(slashActive, 0), slashMatches.length - 1);
        return slashMatches[safe]?.name ?? null;
    };
    const handleSlashDismiss = (): void => {
        if (slashQuery !== null) setDismissedSlashQuery(slashQuery);
    };
    const handleEmojiMove = (delta: 1 | -1): void => {
        if (emojiMatches.length === 0) return;
        setEmojiActive((i) => (i + delta + emojiMatches.length) % emojiMatches.length);
    };
    const handleEmojiAccept = (): string | null => {
        if (emojiMatches.length === 0) return null;
        const safe = Math.min(Math.max(emojiActive, 0), emojiMatches.length - 1);
        return emojiMatches[safe]?.char ?? null;
    };
    const handleEmojiDismiss = (): void => {
        if (emojiQuery !== null) setDismissedEmojiQuery(emojiQuery);
    };

    if (bootError !== null) {
        return (
            <Box flexDirection="column" paddingX={1}>
                <Text color={theme.danger}>Failed to start: {bootError}</Text>
            </Box>
        );
    }

    const viewedSubagent =
        subagentView !== null && subagentView !== "main"
            ? subagentTasks.find((t) => t.id === subagentView)
            : undefined;

    const showHome =
        items.length === 0 &&
        !pendingPrompt &&
        !pendingUserQuestion &&
        !pendingPicker &&
        !pendingConfigEditor &&
        !pendingKeyPrompt &&
        termCols >= HOME_MIN_COLS &&
        termRows >= HOME_MIN_ROWS;

    // The offer lives on the start screen only: once the user has sent
    // anything, it stops being an offer and starts being clutter.
    const showLspOffer =
        lspOffer !== null &&
        items.length === 0 &&
        !pendingPrompt &&
        !pendingUserQuestion &&
        !pendingPicker &&
        !pendingConfigEditor &&
        !pendingKeyPrompt;

    return (
        <LiveRegion maxRows={Math.max(1, termRows - 1)}>
            {showHome && (
                <Home
                    version={pkg.version}
                    username={homeUsername}
                    cwd={prettyCwd()}
                    providerId={providerId}
                    model={modelLabel}
                    recents={homeRecents}
                    recentsLoaded={homeRecentsLoaded}
                    tip={homeTip}
                    inputEmpty={currentInput.length === 0}
                    onResume={(id) => {
                        void loadSession(id).catch((e) => {
                            setError(
                                `resume failed: ${e instanceof Error ? e.message : String(e)}`,
                            );
                        });
                    }}
                />
            )}
            {/* Chat stays mounted in the transcript view with no items: <Static>
                is append-only and its internal cursor is what stops committed
                scrollback re-emitting, so unmounting it would duplicate the
                whole conversation on the way back. */}
            <Chat
                key={chatKey}
                items={viewedSubagent ? NO_CHAT_ITEMS : items}
                streamingText={viewedSubagent ? "" : streamingText}
                streamingContinues={streamingContinues}
                streaming={
                    !viewedSubagent &&
                    streaming &&
                    !pendingPrompt &&
                    !pendingUserQuestion &&
                    !pendingPicker &&
                    !pendingConfigEditor &&
                    !pendingKeyPrompt
                }
                committedCount={viewedSubagent ? 0 : committedCount}
                verbose={verbose}
            />
            {viewedSubagent && (
                <SubagentTranscript
                    title={`${viewedSubagent.kind} · ${viewedSubagent.id}`}
                    status={viewedSubagent.status}
                    items={viewedSubagent.items.map(toChatItem)}
                    queued={viewedSubagent.mailbox.queued()}
                    rejected={viewedSubagent.mailbox.rejected()}
                    onSend={(text) => steerSubagent(viewedSubagent.id, text)}
                    listRows={subagentTasks.length + 2}
                    planRows={
                        plan === null
                            ? 0
                            : planUsageBlock(plan.usage, plan.provider, termCols, Date.now()).length
                    }
                    composerDisabled={pendingKill !== null}
                    verbose={verbose}
                />
            )}
            {!viewedSubagent && (
                <>
                    {error !== null && (
                        <Box marginBottom={1}>
                            <Text color={theme.danger}>error: {error}</Text>
                        </Box>
                    )}
                    {queuedDisplay.length > 0 && (
                        <Box flexDirection="column" marginBottom={1}>
                            {queuedDisplay.map((q) => (
                                <Text key={q.id} color={theme.accent}>
                                    <Text dimColor>↳ queued </Text>
                                    {q.text}
                                </Text>
                            ))}
                            <Text dimColor>↑ to edit</Text>
                        </Box>
                    )}
                    {showLspOffer && lspOffer !== null && (
                        <LspOffer
                            offer={lspOffer}
                            onOpen={() => {
                                void openLspOffer(lspOffer);
                            }}
                        />
                    )}
                    {pendingPrompt ? (
                        <PermissionPrompt
                            payload={pendingPrompt.payload}
                            onRespond={pendingPrompt.respond}
                        />
                    ) : pendingUserQuestion ? (
                        <UserQuestion
                            payload={pendingUserQuestion.payload}
                            onRespond={pendingUserQuestion.respond}
                        />
                    ) : pendingPicker ? (
                        <Picker payload={pendingPicker.payload} onRespond={pendingPicker.respond} />
                    ) : pendingKeyPrompt ? (
                        <KeyPrompt
                            payload={pendingKeyPrompt.payload}
                            onRespond={pendingKeyPrompt.respond}
                        />
                    ) : pendingConfigEditor ? (
                        <ConfigEditor
                            rows={pendingConfigEditor.rows}
                            onClose={pendingConfigEditor.respond}
                        />
                    ) : (
                        <>
                            {slashOpen && (
                                <SlashPicker matches={slashMatches} activeIndex={slashActive} />
                            )}
                            {mentionOpen && (
                                <MentionPicker
                                    matches={mentionMatches}
                                    activeIndex={mentionActive}
                                />
                            )}
                            {emojiOpen && (
                                <EmojiPicker matches={emojiMatches} activeIndex={emojiActive} />
                            )}
                            <ChatInput
                                ref={chatInputRef}
                                onSubmit={send}
                                // Focus is exclusive: while the tab bar has the
                                // keys, a typed "k" must open the stop confirm
                                // and not also land in the buffer.
                                disabled={tabBarFocused}
                                onValueChange={handleValueChange}
                                getCompletion={completeCommand}
                                history={history}
                                mentionOpen={mentionOpen}
                                onMentionMove={handleMentionMove}
                                onMentionAccept={handleMentionAccept}
                                onMentionDismiss={handleMentionDismiss}
                                slashOpen={slashOpen}
                                onSlashMove={handleSlashMove}
                                onSlashAccept={handleSlashAccept}
                                onSlashDismiss={handleSlashDismiss}
                                emojiOpen={emojiOpen}
                                onEmojiMove={handleEmojiMove}
                                onEmojiAccept={handleEmojiAccept}
                                onEmojiDismiss={handleEmojiDismiss}
                                historyDisabled={showHome || tabBarFocused}
                                onUnqueue={popQueuedForEdit}
                                suggestion={suggestion.text}
                                onSuggestionAccept={() => dispatchSuggestion({ type: "accept" })}
                                onSuggestionDismiss={() => dispatchSuggestion({ type: "dismiss" })}
                                onPasteText={pasteText}
                                onClipboardPaste={pasteClipboardImage}
                            />
                        </>
                    )}
                </>
            )}
            <StatusBar
                columns={termCols}
                mode={mode}
                providerId={providerId}
                modelLabel={modelLabel}
                cwd={prettyCwd()}
                streaming={streaming}
                queuedCount={queuedCount}
                contextPct={contextPct(
                    usedTokens,
                    contextWindow,
                    cfgRef.current.compact?.threshold ?? DEFAULT_COMPACT_THRESHOLD,
                )}
                {...statusCost(providerId, sessionCost, cfgRef.current.ui?.showApiEquivalentCost)}
                branch={gitInfo?.branch ?? null}
                dirty={gitInfo?.dirty ?? false}
                updateStatus={updateStatus}
                bgTaskCount={bgTaskCount}
                monitorCount={monitorCount}
                plan={plan}
            />
            {subagentView !== null && (
                <SubagentTabBar
                    tasks={subagentTasks}
                    selectedTab={subagentView}
                    onSelectTab={(tab) => {
                        setSubagentView(tab);
                        setTabBarFocused(true);
                    }}
                    onKill={killSubagent}
                    pendingKill={pendingKill}
                    onPendingKill={setPendingKill}
                    // The list keeps the arrows even while a transcript is
                    // open: selecting a row is what opens it, so ↑↓ move
                    // between agents from anywhere in the panel. The
                    // transcript takes only the keys the composer needs.
                    focused={tabBarFocused}
                    onFocusBack={() => {
                        setTabBarFocused(false);
                        setSubagentView(null);
                    }}
                />
            )}
        </LiveRegion>
    );
};
