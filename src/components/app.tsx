import {
    Box,
    type DOMElement,
    measureElement,
    Text,
    useApp,
    useInput,
    useStdin,
    useStdout,
} from "ink";
import { existsSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import pkg from "../../package.json" with { type: "json" };
import {
    completeCommand,
    dispatch,
    getCommand,
    loadMarkdownCommands,
    matchCommands,
    parseSlash,
    setExtraCommands,
    setMarkdownCommands,
    waitsForChain,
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
import { firstLlamaModel, LLAMA_PROVIDER_ID } from "../providers/llama/index.ts";
import { LLAMA_PLACEHOLDER_MODEL, llamaModelLabel } from "../providers/llama/models.ts";
import { onEmptyPaste } from "../ui/bracketedPaste.ts";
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
import { restoreSeenFiles } from "../pipeline/seenFiles.ts";
import { restoreAutoMemory } from "../pipeline/autoMemory.ts";
import { hasUltrathink } from "../pipeline/ultrathink.ts";
import { GOAL_CLEARED_EVENT, GOAL_SET_EVENT, goalStatusText, newGoal } from "../pipeline/goal.ts";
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
import { resetConversation, resetShapingFlags } from "../pipeline/state.ts";
import { callModel } from "../commands/callModel.ts";
import { setExitNote } from "../onboarding/exitNote.ts";
import { needsWelcome, runWelcome, type WelcomeSurface } from "../onboarding/welcome.ts";
import { type Aside, AsidePanel } from "./asidePanel.tsx";
import { WelcomeScreen, welcomeFit, type WelcomeLine } from "./welcome.tsx";
import {
    anyBackgroundPending,
    anyBackgroundWorking,
    waitForAnyBackgroundCompletion,
    WAKEUP_REMINDERS,
} from "../pipeline/backgroundWakeup.ts";
import type { ToolCallRequest } from "../providers/index.ts";
import type { ReplayedSession } from "../storage/index.ts";
import { getToolOutputDir } from "../storage/paths.ts";
import { meterFromReplay, requestTokens } from "../pipeline/shapers/tokens.ts";
import {
    defaultModelFor,
    findModel,
    getProvider,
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
    countAssistantReplies,
    generateSuggestion,
    NO_SUGGESTION,
    reduceSuggestion,
    shouldGenerateSuggestion,
    type SuggestionEvent,
    type SuggestionState,
} from "../suggest/index.ts";
import { nextMode } from "../permissions/modes.ts";
import { reportStatus } from "../ui/programStatus.ts";
import { formatClock } from "../ui/relativeTime.ts";
import { toolStatusLine } from "./runSummary.ts";
import { permissionStatusLine, replyStatusLine } from "./statusLines.ts";
import { refreshUpdateStatus, type UpdateStatus } from "../update/check.ts";
import { withPersistedModel, type PersistedModel } from "../cli/overrides.ts";
import { Chat, type ChatItem, newChatItemId } from "./chat.tsx";
import { formatIdleCompactNotice, retryLimits } from "./notices.ts";
import {
    applyChange,
    EMPTY_TRANSCRIPT,
    formatElapsed,
    type LiveTranscript,
    TranscriptBuilder,
    type TranscriptChange,
    type TranscriptSnapshot,
    type TranscriptStore,
} from "./transcriptBuilder.ts";
import { ChatInput, type ChatInputHandle } from "./input.tsx";
import { resolveVoice } from "../voice/index.ts";
import { isSpeaking, speak, stopSpeaking } from "../voice/speak.ts";
import { withDictationNote } from "../voice/dictationNote.ts";
import { stripNotes } from "../pipeline/systemNote.ts";
import { spokenReply } from "../voice/spokenReply.ts";
import {
    isSpokenModeOn,
    onSpokenModeChange,
    setSpokenMode,
    setSpokenModeAvailable,
    setSpokenModeSaved,
    setSpokenModeSaver,
} from "../voice/spokenMode.ts";
import { runBangCommand } from "./bangCommand.ts";
import { runEventHooks } from "../hooks/index.ts";
import { destroyBackgroundManager, getBackgroundManager } from "../tools/bash/background.ts";
import {
    destroyBackgroundSubagentManager,
    getBackgroundSubagentManager,
    onSubagentsChanged,
    type BackgroundSubagentTask,
} from "../subagents/background.ts";
import type { MailboxDrain } from "../subagents/mailbox.ts";
import { destroyMonitorManager, getMonitorManager } from "../monitors/index.ts";
import { shutdownBrowser } from "../browser/index.ts";
import { shutdownMcp } from "../mcp/index.ts";
import { GenerationSpeed } from "./genSpeed.ts";
import { QueuedMessage } from "./message.tsx";
import { HomeBelow, HomeHero, HOME_MIN_COLS, HOME_MIN_ROWS, heroWidth } from "./home.tsx";
import { EDGE_MARGIN, LINE_INDENT, PANEL_CHROME_COLS } from "./panel.tsx";
import { LspOffer } from "./lspOffer.tsx";
import { pickTip } from "./homeTips.ts";
import { KeyPrompt } from "./keyPrompt.tsx";
import { MentionPicker } from "./mentionPicker.tsx";
import { PermissionPrompt } from "./permissionPrompt.tsx";
import { Picker } from "./picker.tsx";
import { ConfigEditor } from "./configEditor.tsx";
import { nextAgentExpiry, shownAgents, SubagentTabBar } from "./subagentTabBar.tsx";
import { Screen } from "./screen.tsx";
import { onMainScreen, redrawScreen } from "../ui/screen.ts";
import { SlashPicker } from "./slashPicker.tsx";
import { EmojiPicker } from "./emojiPicker.tsx";
import { ComposerStatus, type PlanReading, StatusBar } from "./statusBar.tsx";
import {
    contextPct,
    displayModel,
    MODE_ROLE,
    NO_COST,
    type SessionCost,
    statusCost,
} from "./statusLayout.ts";
import type { ToolRefusal } from "../pipeline/events.ts";
import { UserQuestion, type UserQuestionPayload } from "./userQuestion.tsx";
import { theme } from "../ui/theme.ts";
import { columnsOf, rowsOf, ttyStdin } from "../ui/tty.ts";

const TEXT_COLUMN = EDGE_MARGIN + LINE_INDENT;

type QueuedSend =
    | {
          readonly kind: "user";
          readonly id: string;
          readonly text: string;
          readonly expanded: string;
          readonly attachments: readonly ExpandedAttachment[];
          readonly images: readonly ImageRef[];
      }
    | { readonly kind: "bang"; readonly id: string; readonly text: string }
    | { readonly kind: "slash"; readonly id: string; readonly text: string }
    | { readonly kind: "hidden"; readonly prompt: string };

// A queued `!` or turn-starting slash command runs on its own; whatever was
// typed after it waits for it.
const runsAlone = (q: QueuedSend): boolean => q.kind === "bang" || q.kind === "slash";

interface QueuedDisplayItem {
    readonly id: string;
    readonly text: string;
}

// Messages typed while the model works are one message to the user: they are
// pulled back for editing as one, so they go out as one bubble and one prompt.
const mergeTyped = (typed: readonly Extract<QueuedSend, { kind: "user" }>[]) => ({
    text: typed.map((q) => q.text).join("\n"),
    expanded: typed.map((q) => q.expanded).join("\n\n"),
    attachments: typed.flatMap((q) => q.attachments),
    images: typed.flatMap((q) => q.images),
});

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
    // The welcome's own lists: one line a row.
    readonly compact?: boolean;
}

interface WelcomeView {
    readonly steps: readonly string[];
    readonly current: number;
    readonly lines: readonly WelcomeLine[];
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
const STOP_ARM_MS = 3000;

const prettyCwd = (): string => {
    const cwd = process.cwd();
    const home = homedir();
    return cwd === home ? "~" : cwd.startsWith(`${home}/`) ? `~${cwd.slice(home.length)}` : cwd;
};

const projectHasNotes = (cwd: string): boolean =>
    existsSync(join(cwd, "CLAUDE.md")) || existsSync(join(cwd, "YE.md"));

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

    for (const msg of replayed.transcript) {
        if (msg.role === "user" && typeof msg.content === "string") {
            // The user never saw Ye's notes; a message that was nothing but one
            // (a background wakeup) gets no bubble, as it had none live.
            const shown = stripNotes(msg.content);
            if (shown === "" && msg.content.trim() !== "") continue;
            const mode = replayed.userModes.get(msg);
            items.push({
                kind: "message",
                id: newChatItemId(),
                role: "user",
                content: shown,
                ...(mode !== undefined ? { mode } : {}),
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

const NO_TRANSCRIPT: LiveTranscript = { items: [], streamingText: "" };

const noSubscription = (): (() => void) => () => {};
const emptyTranscript = (): TranscriptSnapshot => EMPTY_TRANSCRIPT;

// The open subagent's transcript, live. Nothing is subscribed while the main
// chat is on screen.
const useTranscript = (store: TranscriptStore | null): TranscriptSnapshot =>
    useSyncExternalStore(store?.subscribe ?? noSubscription, store?.get ?? emptyTranscript);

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
            "AUTO",
    );
    const [providerId, setProviderId] = useState<string>(initialCfg.defaultProvider);
    const [model, setModelState] = useState<string>(initialCfg.defaultModel.model);
    const modelLabel =
        findModel(model)?.label ??
        findFreeModelLabel(model) ??
        (providerId === LLAMA_PROVIDER_ID ? llamaModelLabel(model) : model);
    // Items and the streaming text are one state so a paragraph moving from one
    // to the other is one render (see TranscriptChange).
    const [live, setLive] = useState<LiveTranscript>(NO_TRANSCRIPT);
    const { items, streamingText } = live;
    const setItems = (update: ChatItem[] | ((prev: ChatItem[]) => ChatItem[])): void =>
        setLive((l) => ({ ...l, items: typeof update === "function" ? update(l.items) : update }));
    const setStreamingText = (text: string): void =>
        setLive((l) => (l.streamingText === text ? l : { ...l, streamingText: text }));
    const applyTranscript = (change: TranscriptChange): void =>
        setLive((l) => applyChange(l, change));
    const [homeRecents, setHomeRecents] = useState<readonly SessionSummary[]>([]);
    const [homeRecentsLoaded, setHomeRecentsLoaded] = useState(false);
    const [homeTip, setHomeTip] = useState<string>(() => pickTip(projectHasNotes(process.cwd())));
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
    // The /btw panel: open over the input until it is closed.
    const [aside, setAside] = useState<Aside | null>(null);
    const promptOpen =
        aside !== null ||
        pendingPrompt !== null ||
        pendingUserQuestion !== null ||
        pendingPicker !== null ||
        pendingKeyPrompt !== null ||
        pendingConfigEditor !== null;
    // A prompt the running turn raises covers the panel until it is answered.
    const asideShown = aside !== null && pendingPrompt === null && pendingUserQuestion === null;
    // At most one language-server install offer, surfaced once per session
    // start. Never a queue: the second one waits for the next session.
    const [lspOffer, setLspOffer] = useState<InstallOffer | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [bootError, setBootError] = useState<string | null>(null);
    const [welcome, setWelcome] = useState<WelcomeView | null>(null);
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
    // Bumped when the transcript should show its newest output again: a prompt
    // sent, another conversation opened, history replaced.
    const [jumpToken, setJumpToken] = useState(0);
    const jumpToBottom = (): void => setJumpToken((t) => t + 1);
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
    const [voiceSetup, setVoiceSetup] = useState(() => resolveVoice(initialCfg));
    const voiceRef = useRef(voiceSetup);
    voiceRef.current = voiceSetup;
    // A hands-free message started with a talk phrase: the reply that ends the
    // chain is read aloud.
    const speakReplyRef = useRef(false);
    // The chain answers a hands-free message: if SpokenReplies turns the mode on
    // during it, its own reply is read aloud too.
    const handsFreeChainRef = useRef(false);
    // Shown under the input until the reading starts.
    const [answerAloud, setAnswerAloud] = useState(false);
    // SpokenReplies turned spoken replies on for this conversation, or
    // SpokenRepliesAlways saved them as on.
    const spokenMode = useSyncExternalStore(onSpokenModeChange, isSpokenModeOn);
    useEffect(() => {
        setSpokenModeAvailable(voiceSetup?.always != null && voiceSetup.speech !== null);
    }, [voiceSetup]);
    useEffect(() => {
        setSpokenModeSaved(initialCfg.voice?.speakReplies === true);
        setSpokenModeSaver((on) =>
            saveConfigEdits([{ path: "voice.speakReplies", value: on ? true : undefined }]),
        );
        return () => setSpokenModeSaver(null);
    }, []);
    const streamingRef = useRef(false);
    const queueRef = useRef<QueuedSend[]>([]);
    const abortRef = useRef<AbortController | null>(null);
    const asideAbortRef = useRef<AbortController | null>(null);
    const bgWakeupRef = useRef<AbortController | null>(null);
    const chainsRef = useRef(new Set<Promise<void>>());
    const stoppingChainRef = useRef(false);
    const idleCompactRef = useRef<AbortController | null>(null);
    const chatInputRef = useRef<ChatInputHandle | null>(null);
    const imageDraftRef = useRef<ImageDraft>(newImageDraft());
    // Track total work time across a chain of queued sends so the footer
    // under the reply reflects the full hand-off duration, not just the final
    // turn.
    const chainStartRef = useRef<number | null>(null);
    const chainSpeedRef = useRef(new GenerationSpeed());
    const chainFailedRef = useRef(false);
    // The error that ended the chain, if one did, as opposed to a Ctrl+C.
    const chainErrorRef = useRef<string | null>(null);
    const [queuedCount, setQueuedCount] = useState(0);
    // Pending user messages waiting for the in-flight turn to finish. Kept out
    // of `items` so streaming output doesn't push them up the transcript —
    // they're rendered in a pinned panel above the input until drained.
    const [queuedDisplay, setQueuedDisplay] = useState<readonly QueuedDisplayItem[]>([]);
    const [usedTokens, setUsedTokens] = useState(0);
    const [contextWindow, setContextWindow] = useState(0);
    const [bgTaskCount, setBgTaskCount] = useState(0);
    const [monitorCount, setMonitorCount] = useState(0);
    // When the active /goal was set, for the status bar; null when none is.
    const [goalSince, setGoalSince] = useState<number | null>(null);
    const [plan, setPlan] = useState<PlanReading | null>(null);
    // Set by the plan-usage effect for the provider in use; turn.end calls it
    // with force so the numbers land with the reply that produced them.
    const refreshPlanRef = useRef<(force: boolean) => void>(() => {});
    const [gitInfo, setGitInfo] = useState<GitInfo | null>(null);
    // Which conversation the screen shows: "main", or a subagent's id. Both
    // are drawn by the same Chat, input and status bar; only the transcript
    // and where a typed message goes differ.
    const [selectedAgent, setSelectedAgent] = useState("main");
    // True while ↑↓, Enter and Ctrl+K belong to the agent list.
    const [listFocused, setListFocused] = useState(false);
    // The list's cursor: ↑↓ move it, Enter opens what it is on.
    const [highlightedAgent, setHighlightedAgent] = useState("main");
    // Lives here rather than in the list because the input stays live
    // alongside it and must not take the confirm keystroke as text.
    const [pendingKill, setPendingKill] = useState<string | null>(null);
    // The open agent a first Ctrl+C armed a stop for; a second one within
    // STOP_ARM_MS stops it.
    const [stopArmed, setStopArmed] = useState<string | null>(null);
    useEffect(() => {
        if (stopArmed === null) return;
        const timer = setTimeout(() => setStopArmed(null), STOP_ARM_MS);
        return () => clearTimeout(timer);
    }, [stopArmed]);
    // Bumped whenever the subagent manager reports a change; the list itself is
    // read from the manager during render.
    const [agentsVersion, setAgentsVersion] = useState(0);
    const allAgents = useMemo<readonly BackgroundSubagentTask[]>(() => {
        const s = stateRef.current;
        return s ? [...getBackgroundSubagentManager(s.sessionId).allTasks()] : [];
    }, [agentsVersion]);
    const agentTasks = useMemo(
        () => shownAgents(allAgents, Date.now(), selectedAgent),
        [allAgents, selectedAgent],
    );
    // A finished agent leaves the list when its linger runs out; nothing else
    // would redraw the list at that moment.
    useEffect(() => {
        const next = nextAgentExpiry(allAgents, Date.now());
        if (next === null) return;
        const timer = setTimeout(() => setAgentsVersion((v) => v + 1), next - Date.now() + 50);
        return () => clearTimeout(timer);
    }, [allAgents]);
    const viewed =
        selectedAgent === "main" ? undefined : agentTasks.find((t) => t.id === selectedAgent);
    const viewedTranscript = useTranscript(viewed?.transcript ?? null);
    const shownItems = viewed ? viewedTranscript.items : items;
    const shownStreaming = viewed ? viewedTranscript.streaming : streaming;
    const [sessionCost, setSessionCost] = useState<SessionCost>(NO_COST);
    const [history, setHistory] = useState<readonly string[]>([]);
    // Mirror of `history` so send() can dedup against the most-recent entry
    // without re-rendering on every read.
    const historyRef = useRef<readonly string[]>([]);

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
        reportStatus({ state: "idle" });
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

    const { stdout } = useStdout();
    const { stdin, setRawMode, isRawModeSupported } = useStdin();

    // Same handoff Ctrl+G uses for $EDITOR: the callback runs synchronously so
    // Ink's event loop is blocked while the child owns the terminal.
    const suspendTty = <T,>(fn: () => T): T => {
        const tty = ttyStdin(stdin);
        if (isRawModeSupported) setRawMode(false);
        tty?.setRawMode(false);
        try {
            return onMainScreen(fn);
        } finally {
            tty?.setRawMode(true);
            if (isRawModeSupported) setRawMode(true);
        }
    };

    const [termCols, setTermCols] = useState(columnsOf(stdout));
    const [termRows, setTermRows] = useState(rowsOf(stdout));
    // Rows the transcript pane got, measured after each frame: the bottom
    // grows with a multi-row draft, a prompt or the agent list.
    const paneRef = useRef<DOMElement | null>(null);
    const [paneRows, setPaneRows] = useState(termRows);
    useEffect(() => {
        if (paneRef.current === null) return;
        const { height } = measureElement(paneRef.current);
        if (height > 0 && height !== paneRows) setPaneRows(height);
    });
    useEffect(() => {
        if (!stdout) return;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const onResize = (): void => {
            setTermCols(columnsOf(stdout));
            setTermRows(rowsOf(stdout));
            if (timer) clearTimeout(timer);
            // Rows the terminal rewrapped at the new width are not where Ink's
            // last frame put them, so the next frame is drawn on a blank screen.
            timer = setTimeout(redrawScreen, 50);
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
        const result = getBackgroundSubagentManager(s.sessionId).message(
            taskId,
            text,
            {
                parentProjectId: s.projectId,
                parentProjectRoot: s.projectRoot,
                parentSessionId: s.sessionId,
                contextWindow: s.contextWindow,
                config: cfgRef.current,
                provider,
                signal: new AbortController().signal,
            },
            "user",
        );
        if (!result.ok) return result.error;
        if (result.kind === "resumed") {
            refreshBgCount();
            void armBackgroundWakeup();
        }
        return "";
    };

    const unqueueSteers = (taskId: string): string | null => {
        const s = stateRef.current;
        if (!s) return null;
        return getBackgroundSubagentManager(s.sessionId).unqueue(taskId);
    };

    const killSubagent = (taskId: string): void => {
        const s = stateRef.current;
        if (!s) return;
        getBackgroundSubagentManager(s.sessionId).kill(taskId, "user");
        refreshBgCount();
    };

    useEffect(
        () =>
            onSubagentsChanged(() => {
                setAgentsVersion((v) => v + 1);
                refreshBgCount();
            }),
        [],
    );

    const switchAgent = (next: string): void => {
        setPendingKill(null);
        setStopArmed(null);
        if (next === selectedAgent) return;
        jumpToBottom();
        setSelectedAgent(next);
    };

    // The open agent can vanish under the view (/clear destroys the manager),
    // and the list can empty out while it holds the keys.
    useEffect(() => {
        if (selectedAgent !== "main" && viewed === undefined) switchAgent("main");
        if (agentTasks.length === 0 && listFocused) setListFocused(false);
    });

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

    // Progress lines are batched into whole chat items, so a command printing
    // fast does not re-render the transcript once per line.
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
            queueRef.current.flatMap((q) =>
                q.kind === "hidden" ? [] : [{ id: q.id, text: q.text }],
            ),
        );
    };

    // ↑ on an empty input pulls everything typed into the queue back out for
    // editing, messages and commands alike, one per line in queue order, as
    // Claude Code does. Only the raw typed text is restored: mentions are
    // re-expanded (and their attachments rebuilt) when it's submitted again.
    // Hidden prompts stay queued; they were never typed.
    const popQueuedForEdit = (): string | null => {
        const typed = queueRef.current.filter(
            (q): q is Exclude<QueuedSend, { kind: "hidden" }> => q.kind !== "hidden",
        );
        if (typed.length === 0) return null;
        queueRef.current = queueRef.current.filter((q) => q.kind === "hidden");
        syncQueueDisplay();
        return typed.map((q) => q.text).join("\n");
    };

    // Typed messages join the running chain at its next turn — after the call in
    // flight finishes, never by interrupting it — instead of waiting for the
    // whole chain to end. Hidden prompts (commands, skills) still wait. A queue
    // left when the chain ends is sent by drainQueue as a prompt of its own, so
    // hasQueued never revives the chain.
    // A message typed after a queued `!` command waits for it, so the model
    // reads the command's output first.
    const mainMailbox: MailboxDrain = {
        drain: () => {
            const cut = queueRef.current.findIndex(runsAlone);
            const ahead = cut === -1 ? queueRef.current : queueRef.current.slice(0, cut);
            const typed = ahead.filter(
                (q): q is Extract<QueuedSend, { kind: "user" }> => q.kind === "user",
            );
            if (typed.length === 0) return [];
            queueRef.current = queueRef.current.filter(
                (q) => q.kind !== "user" || !typed.includes(q),
            );
            syncQueueDisplay();
            const merged = mergeTyped(typed);
            appendUserToChat(merged.text, merged.attachments);
            return [
                {
                    id: typed[0]!.id,
                    text: merged.expanded,
                    from: "user",
                    images: merged.images,
                    queuedAt: Date.now(),
                    status: "delivered",
                    rejection: "",
                },
            ];
        },
        hasQueued: () => false,
        rejectQueued: () => {},
    };

    const sentMode = (): { mode?: PermissionMode } => {
        const mode = stateRef.current?.mode;
        return mode !== undefined ? { mode } : {};
    };

    const appendUserToChat = (text: string, attachments: readonly ExpandedAttachment[]): void => {
        const userItem: ChatItem = {
            kind: "message",
            id: newChatItemId(),
            role: "user",
            content: text,
            ...sentMode(),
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
        setItems((prev) => [...prev, userItem, ...readItems]);
    };

    // A chain left running would keep writing to the session being replaced
    // (which then throws "session closed") and into the history the new one
    // starts from.
    const stopChain = async (): Promise<void> => {
        queueRef.current = [];
        syncQueueDisplay();
        stoppingChainRef.current = true;
        try {
            abortRef.current?.abort();
            await Promise.allSettled([...chainsRef.current]);
        } finally {
            stoppingChainRef.current = false;
        }
        bgWakeupRef.current?.abort();
        bgWakeupRef.current = null;
    };

    const rotateSession = async (): Promise<void> => {
        const state = stateRef.current;
        if (!state) return;
        await stopChain();
        stopSpeaking();
        speakReplyRef.current = false;
        handsFreeChainRef.current = false;
        setAnswerAloud(false);
        setSpokenMode(false);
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
        resetConversation(state);
        setGoalSince(null);
        setItems([]);
        setError(null);
        setUsedTokens(0);
        setSessionCost(NO_COST);
        setBgTaskCount(0);
        setMonitorCount(0);
        titleGeneratedRef.current = false;
        resetTerminalTitle();
        jumpToBottom();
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
        const target = resolveTitleCall(provider);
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
    // in the empty input, on the provider's small model (providers/smallModel.ts).
    // Every failure is silent — a suggestion that doesn't arrive is simply a
    // suggestion the user never sees.
    const triggerSuggestion = (chainFailed: boolean): void => {
        const state = stateRef.current;
        const provider = providerRef.current;
        if (!state || !provider) return;
        const gate = shouldGenerateSuggestion({
            enabled: cfgRef.current.suggestions?.enabled !== false,
            chainFailed,
            streaming: streamingRef.current,
            showing: suggestionRef.current.text !== null,
            planMode: state.mode === "PLAN",
            assistantReplies: countAssistantReplies(state.history),
        });
        if (!gate) return;
        void generateSuggestion({
            activeProvider: provider,
            activeModel: state.activeModel ?? cfgRef.current.defaultModel.model,
            history: state.history,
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
        await stopChain();
        const newSession = await openExistingSession(state.projectId, sessionId);
        const oldSession = sessionRef.current;
        sessionRef.current = newSession;
        state.sessionId = newSession.sessionId;
        // The agent list reads the manager of the current session id.
        setAgentsVersion((v) => v + 1);
        if (oldSession) await oldSession.close().catch(() => {});

        state.history = [...replayed.history];
        state.tokenMeter = meterFromReplay(state.history, replayed.promptTokens);
        state.sessionRules = restoredSessionRules(cfgRef.current, replayed.sessionRules);
        await restoreSeenFiles(state, replayed.seenFiles);
        await restoreAutoMemory(state, replayed.memory);
        state.lastGitStatusHash = undefined;
        // The goal comes back with its timer and check count reset.
        state.goal = replayed.goal === null ? undefined : newGoal(replayed.goal);
        state.lastGoal = undefined;
        setGoalSince(state.goal?.setAt ?? null);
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
        jumpToBottom();
        setItems(replayItems);
        setError(null);
        setUsedTokens(requestTokens(state));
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

        await stopChain();
        await rewindToTurn(state.projectId, state.sessionId, target.firstTurnGlobalIdx);
        await session.appendEvent({
            type: "rewind",
            upToPrompt: target.ordinal,
            firstTurnGlobalIdx: target.firstTurnGlobalIdx,
        });

        // The files were restored and the reads that saw them are gone, so a
        // later turn must neither diff them as changed nor edit them unread.
        state.turnState.readFiles.clear();
        state.savedSeenFiles = new Map();
        state.lastGitStatusHash = undefined;
        state.sessionRules = [];
        state.denialTrail = null;
        state.compactedThisTurn = false;
        state.ghostWaitFiredThisPrompt = false;
        resetShapingFlags(state);

        // Take history and UI items from a second replay, which has the rewind
        // marker just written. The live history may be a summary that covers the
        // chosen prompt, and only the file still has the messages behind it.
        const after = await replaySessionFile(session.path);
        state.history = [...after.history];
        // Grants made under a rewound prompt are gone from the re-replay, so the
        // in-memory set is rebuilt from it rather than kept.
        state.sessionRules = restoredSessionRules(cfgRef.current, after.sessionRules);
        const newItems = buildItemsFromReplay(after);
        jumpToBottom();
        setItems(newItems);
        setError(null);
        setUsedTokens(requestTokens(state));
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
        const nextModel =
            nextId === LLAMA_PROVIDER_ID
                ? ((await firstLlamaModel(built.cfg)) ?? LLAMA_PLACEHOLDER_MODEL)
                : (defaultModelFor(nextId)?.id ?? built.cfg.defaultModel.model);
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
        state.tokenMeter = undefined;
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
            state.tokenMeter = undefined;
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

    const pick = (payload: PickerPayload, compact = false): Promise<string | null> => {
        return new Promise<string | null>((resolve) => {
            setPendingPicker({
                payload,
                compact,
                respond: (id) => {
                    setPendingPicker(null);
                    resolve(id);
                },
            });
        });
    };

    const addWelcomeLines = (text: string, tone: WelcomeLine["tone"]): void => {
        const added = text
            .split("\n")
            .filter((line) => line.trim().length > 0)
            .map((line) => ({ text: line, tone }));
        setWelcome((w) => (w === null ? w : { ...w, lines: [...w.lines, ...added] }));
    };

    const welcomeSurface: WelcomeSurface = {
        pick: (payload) => pick(payload, true),
        pickDetailed: (payload) => pick(payload),
        askSecret: (title, description) => askForKey({ title, description }),
        askText: (title, description, initial) =>
            askForKey({ title, description, plain: true, ...(initial ? { initial } : {}) }),
        steps: (steps, current) => setWelcome((w) => (w === null ? w : { ...w, steps, current })),
        say: (text, tone = "plain") => addWelcomeLines(text, tone),
        clearLines: () => setWelcome((w) => (w === null ? w : { ...w, lines: [] })),
        streamOutput: () => ({ write: (line) => addWelcomeLines(line, "plain"), close: () => {} }),
        suspendTty,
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
        setVoiceSetup(resolveVoice(fresh));
        setSpokenModeSaved(fresh.voice?.speakReplies === true);
    };

    const askSecret = (title: string, description: string): Promise<string | null> =>
        askForKey({ title, description });

    const askText = (
        title: string,
        description: string,
        initial?: string,
    ): Promise<string | null> =>
        askForKey({ title, description, plain: true, ...(initial ? { initial } : {}) });

    const reloadProvider = async (): Promise<number> => {
        const state = stateRef.current;
        if (!state) throw new Error("session not ready");
        const provider = getProvider(cfgRef.current, providerId);
        providerRef.current = provider;
        const nextWindow = await provider.getContextSize(state.activeModel ?? model);
        state.contextWindow = nextWindow;
        setContextWindow(nextWindow);
        return nextWindow;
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

    // Runs beside whatever the main chat is doing and touches none of its state:
    // sharing the chain's streaming flag and abort controller once let the next
    // message start a second chain on the same history.
    const askAside = (question: string): void => {
        const state = stateRef.current;
        const provider = providerRef.current;
        if (!state || !provider) throw new Error("session not ready");

        const ctrl = new AbortController();
        asideAbortRef.current = ctrl;
        setAside({ question, answer: "", status: "asking", error: "" });
        const update = (change: Partial<Aside>): void => {
            if (!ctrl.signal.aborted) setAside((a) => (a === null ? null : { ...a, ...change }));
        };

        let text = "";
        let flush: ReturnType<typeof setTimeout> | null = null;
        runAside({
            state,
            provider,
            config: cfgRef.current,
            question,
            signal: ctrl.signal,
            onDelta: (delta) => {
                text += delta;
                flush ??= setTimeout(() => {
                    flush = null;
                    update({ answer: text });
                }, 16);
            },
        })
            .then(
                (answer) => update({ answer, status: "done" }),
                (e: unknown) =>
                    update({
                        status: "failed",
                        error: e instanceof Error ? e.message : String(e),
                    }),
            )
            .finally(() => {
                if (flush !== null) clearTimeout(flush);
            });
    };

    const closeAside = (): void => {
        asideAbortRef.current?.abort();
        asideAbortRef.current = null;
        setAside(null);
    };

    const runSlash = async (text: string): Promise<void> => {
        const parsed = parseSlash(text);
        if (!parsed) return;
        const state = stateRef.current;
        if (!state) {
            setError("session not ready");
            return;
        }
        if (getCommand(parsed.name)?.offTranscript !== true) {
            setItems((prev) => [
                ...prev,
                {
                    kind: "message",
                    id: newChatItemId(),
                    role: "user",
                    content: text,
                    mode: state.mode,
                },
            ]);
        }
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
            askSecret,
            askText,
            suspendTty,
            reloadProvider,
            setGoal: (condition) => {
                const s = stateRef.current;
                if (!s) return;
                s.goal = newGoal(condition);
                setGoalSince(s.goal.setAt);
                sessionRef.current
                    ?.appendEvent({ type: GOAL_SET_EVENT, condition })
                    .catch(() => {});
            },
            clearGoal: () => {
                const s = stateRef.current;
                const condition = s?.goal?.condition ?? null;
                if (!s || condition === null) return null;
                s.goal = undefined;
                setGoalSince(null);
                sessionRef.current?.appendEvent({ type: GOAL_CLEARED_EVENT }).catch(() => {});
                return condition;
            },
            goalStatus: () =>
                stateRef.current ? goalStatusText(stateRef.current) : "No goal set.",
            getOutputStyle: () => stateRef.current?.outputStyle,
            setOutputStyle: (name) => {
                if (stateRef.current) stateRef.current.outputStyle = name;
            },
            getSessionEffort: () => stateRef.current?.sessionEffort,
            setSessionEffort: (effort) => {
                if (stateRef.current) stateRef.current.sessionEffort = effort;
            },
            getHistory: () => stateRef.current?.history ?? [],
            getUsedTokens: () => (stateRef.current ? requestTokens(stateRef.current) : 0),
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
                const session = sessionRef.current;
                const p = providerRef.current;
                if (!s || !session || !p) throw new Error("session not ready");
                const result = await runManualCompact({
                    state: s,
                    session,
                    provider: p,
                    config: cfgRef.current,
                    model: s.activeModel ?? cfgRef.current.defaultModel.model,
                    focus,
                });
                setUsedTokens(requestTokens(s));
                return result;
            },
            askAside,
            callModel: async (messages, callKind) => {
                const s = stateRef.current;
                const p = providerRef.current;
                if (!s || !p) throw new Error("session not ready");
                return await callModel({
                    provider: p,
                    config: cfgRef.current,
                    model: s.activeModel ?? cfgRef.current.defaultModel.model,
                    sessionId: s.sessionId,
                    projectId: s.projectId,
                    messages,
                    callKind,
                });
            },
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
    // A queued `!` command runs on its own, and its output then leads the
    // messages queued behind it; messages ahead of it go out first.
    const drainQueue = async (lead?: string): Promise<boolean> => {
        const first = queueRef.current[0];
        if (lead === undefined && first?.kind === "bang") {
            queueRef.current = queueRef.current.slice(1);
            syncQueueDisplay();
            await runBang(first.text);
            return true;
        }
        if (lead === undefined && first?.kind === "slash") {
            queueRef.current = queueRef.current.slice(1);
            syncQueueDisplay();
            await runSlash(first.text);
            // A command that ended up sending nothing (bad args) must not
            // strand what was queued behind it.
            return streamingRef.current || (await drainQueue());
        }
        const cut = queueRef.current.findIndex(runsAlone);
        const queued = cut === -1 ? queueRef.current : queueRef.current.slice(0, cut);
        queueRef.current = cut === -1 ? [] : queueRef.current.slice(cut);
        syncQueueDisplay();
        if (queued.length === 0 && lead === undefined) return false;
        const typed = queued.filter(
            (q): q is Extract<QueuedSend, { kind: "user" }> => q.kind === "user",
        );
        const merged = typed.length > 0 ? mergeTyped(typed) : null;
        if (merged) appendUserToChat(merged.text, merged.attachments);
        // In queue order, the typed text where the first typed message stood.
        const parts: string[] = lead !== undefined ? [lead] : [];
        for (const q of queued) {
            if (q.kind === "hidden") parts.push(q.prompt);
            else if (q === typed[0] && merged) parts.push(merged.expanded);
        }
        await sendNow(
            parts.join("\n\n"),
            merged?.images ?? [],
            merged !== null && hasUltrathink(merged.text),
        );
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
            {
                kind: "message",
                id: newChatItemId(),
                role: "user",
                content: `! ${command}`,
                mode: state.mode,
            },
            {
                kind: "toolCall",
                entry: { id, name: "Bash", args: { command }, status: "running", showOutput: true },
            },
        ]);
        let output: string;
        try {
            output = await runBangCommand(
                command,
                state.projectRoot,
                ctrl.signal,
                getToolOutputDir(state.projectId),
            );
        } finally {
            streamingRef.current = false;
            abortRef.current = null;
            setStreaming(false);
        }
        // Recorded like the Bash tool's result: a non-zero exit is a `· exit N`
        // on the line, not an error whose first line is the `<bash …>` header.
        setItems((prev) =>
            prev.map((item) =>
                item.kind === "toolCall" && item.entry.id === id
                    ? {
                          kind: "toolCall",
                          entry: {
                              ...item.entry,
                              status: "done",
                              result: { ok: true, value: output },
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
                // A run with --provider or --model keeps the plain key prompt:
                // the flags already say which provider, and nothing is saved.
                if (persistedModel == null && needsWelcome(cfgRef.current)) {
                    setWelcome({ steps: ["Provider"], current: 0, lines: [] });
                    const chosen = await runWelcome(welcomeSurface, cfgRef.current);
                    if (cancelled) return;
                    if (chosen === null) {
                        setExitNote(
                            "Ye needs a provider to start. Run ye again to choose one, or set an API key such as OPENROUTER_API_KEY.",
                        );
                        exit();
                        return;
                    }
                    await saveConfigEdits(chosen.edits);
                    if (cancelled) return;
                    setProviderId(chosen.providerId);
                    setModelState(chosen.model);
                    setWelcome(null);
                }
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
                setUsedTokens(requestTokens(state));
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

    // Ctrl+C on an empty input, and a /voice-always cancel phrase.
    const stopRunning = (): void => {
        if (streamingRef.current && abortRef.current) {
            // If the user already queued a follow-up while the model was
            // streaming, treat it as "interrupt and proceed": abort the current
            // turn and let sendNow's finally-path drain the next queued message
            // immediately. Otherwise, clear and post a "(stopped)" marker so
            // the user sees the abort took effect.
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
    };

    useInput((input, key) => {
        // Any key stops a reply being read aloud, and still does what it does.
        if (isSpeaking()) stopSpeaking();
        if (key.ctrl && input === "c") {
            // Ctrl+C: cancel reverse-search → clear input → abort stream → no-op.
            // Use /exit to quit. Search is checked first because it empties the
            // buffer while active, so currentInput is "" and Ctrl+C would
            // otherwise fall through and abort a live stream.
            if (chatInputRef.current?.isSearching()) {
                chatInputRef.current.cancelSearch();
                return;
            }
            // The panel on screen is what it closes, not the turn behind it.
            if (asideShown) {
                closeAside();
                return;
            }
            if (currentInput.length > 0) {
                // The input stays mounted, hidden, under an open prompt; the
                // draft must survive the prompt, not be cleared unseen.
                if (!promptOpen) chatInputRef.current?.clear();
                return;
            }
            // An open agent is what Ctrl+C stops, never the main chat's turn
            // behind it.
            if (viewed) {
                if (viewed.status !== "running") return;
                if (stopArmed === viewed.id) {
                    setStopArmed(null);
                    killSubagent(viewed.id);
                } else {
                    setStopArmed(viewed.id);
                }
                return;
            }
            stopRunning();
            return;
        }
        if (key.ctrl && input === "o") {
            setVerbose((v) => !v);
            // Every height changes, so a scroll offset no longer points at
            // what was being read.
            jumpToBottom();
            return;
        }
        // Typing or editing the draft puts the keys back in the input. The list
        // keeps ↑↓, Enter and Ctrl+K; a stop confirm takes the next key whole.
        if (
            listFocused &&
            pendingKill === null &&
            !key.upArrow &&
            !key.downArrow &&
            !key.return &&
            !key.tab &&
            !key.escape &&
            ((input.length > 0 && !key.ctrl && !key.meta) ||
                key.backspace ||
                key.delete ||
                key.leftArrow ||
                key.rightArrow)
        ) {
            setListFocused(false);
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
            const next = nextMode(
                stateRef.current.mode,
                cfgRef.current.permissions?.defaultMode ?? "AUTO",
            );
            stateRef.current.mode = next;
            stateRef.current.denialTrail = null;
            setMode(next);
            sessionRef.current?.appendEvent({ type: "mode.changed", mode: next }).catch(() => {});
        }
    });

    const sendNow = (
        text: string,
        images: readonly ImageRef[] = [],
        ultrathink = false,
    ): Promise<void> => {
        const chain = runChain(text, images, ultrathink);
        chainsRef.current.add(chain);
        const forget = (): void => {
            chainsRef.current.delete(chain);
        };
        chain.then(forget, forget);
        return chain;
    };

    const runChain = async (
        text: string,
        images: readonly ImageRef[],
        ultrathink: boolean,
    ): Promise<void> => {
        idleCompactRef.current?.abort();
        dispatchSuggestion({ type: "send" });
        if (chainStartRef.current === null) {
            chainStartRef.current = Date.now();
            chainSpeedRef.current = new GenerationSpeed();
            chainFailedRef.current = false;
            chainErrorRef.current = null;
        }
        streamingRef.current = true;
        abortRef.current = new AbortController();
        setStreaming(true);
        setStreamingText("");
        reportStatus({ state: "working" });

        const transcript = new TranscriptBuilder(
            { apply: applyTranscript },
            retryLimits(cfgRef.current),
        );

        try {
            const stream = queryLoop({
                provider: providerRef.current!,
                config: cfgRef.current,
                state: stateRef.current!,
                session: sessionRef.current!,
                userPrompt: text,
                images,
                signal: abortRef.current.signal,
                mailbox: mainMailbox,
                ultrathink,
            });

            for await (const evt of stream) {
                transcript.handle(evt);
                chainSpeedRef.current.observe(evt);
                switch (evt.type) {
                    case "turn.start": {
                        streamingRef.current = true;
                        setStreaming(true);
                        reportStatus({ state: "working" });
                        break;
                    }
                    case "model.toolCall": {
                        reportStatus({ state: "working", msg: toolStatusLine(evt.name, evt.args) });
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
                    case "permission.prompt": {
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
                    case "goal.update": {
                        if (stateRef.current?.goal === undefined) setGoalSince(null);
                        break;
                    }
                    case "turn.end": {
                        // Hide the spinner between turns (ghost-wait suppression
                        // can hold one for 15-30s), but keep streamingRef set: it
                        // is what makes a message sent now queue, and clearing it
                        // here started a second chain on the same history.
                        setStreaming(false);
                        if (evt.error || evt.stopReason === "user_cancel") {
                            if (evt.error) {
                                setError(evt.error.message);
                                chainErrorRef.current = evt.error.message;
                            }
                            chainFailedRef.current = true;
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
            transcript.finish();
            transcript.stopOpenCalls();
            streamingRef.current = false;
            abortRef.current = null;
            setStreaming(false);
            setStreamingText("");
            if (stateRef.current) {
                setUsedTokens(requestTokens(stateRef.current));
            }
            refreshBgCount();
        }

        // Drain the next queued message, if any. User messages are flushed to
        // the chat history at this point — that's the moment they "actually
        // send", and they should appear in the transcript in the right slot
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
        else if (sessionId !== undefined && anyBackgroundWorking(sessionId)) {
            reportStatus({ state: "working", msg: "Waiting on background work" });
        } else reportStatus({ state: "done", msg: replyStatusLine(transcript.lastReply) });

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
                const speed = chainSpeedRef.current.perSecond();
                const footer = [
                    displayModel(modelLabel),
                    formatElapsed(elapsedSec),
                    ...(speed !== null ? [`${speed} tok/s`] : []),
                    `Finished ${formatClock(new Date())}`,
                ].join(" · ");
                setItems((prev) => {
                    const last = prev[prev.length - 1];
                    if (last?.kind === "message" && last.role === "assistant") {
                        return [...prev.slice(0, -1), { ...last, footer }];
                    }
                    // A chain that ended on something other than a reply gets
                    // the footer as a line of its own, at the reply column.
                    return [
                        ...prev,
                        { kind: "system", id: newChatItemId(), content: `  ${footer}` },
                    ];
                });
            }
        }

        triggerSuggestion(failed);

        const speakIt = speakReplyRef.current || (handsFreeChainRef.current && isSpokenModeOn());
        speakReplyRef.current = false;
        handsFreeChainRef.current = false;
        if (speakIt && !failed) readAloud(transcript.lastReply);
        else setAnswerAloud(false);

        await armBackgroundWakeup();
    };

    // Fire-and-forget: the small model shortens the reply to what is worth
    // hearing, then it plays. Nothing here is worth an error on screen.
    const readAloud = (reply: string): void => {
        const speech = voiceRef.current?.speech ?? null;
        const state = stateRef.current;
        const provider = providerRef.current;
        if (speech === null || !state || !provider || reply.trim().length === 0) {
            setAnswerAloud(false);
            return;
        }
        void spokenReply({
            reply,
            provider,
            activeModel: state.activeModel ?? cfgRef.current.defaultModel.model,
            sessionId: state.sessionId,
            projectId: state.projectId,
        })
            .then((spoken) => {
                // A new message since then: its reply is the one that matters.
                if (streamingRef.current || spoken.text.length === 0) return;
                setAnswerAloud(false);
                return speak(speech, spoken.lang, spoken.text);
            })
            .catch(() => {})
            .finally(() => {
                // A new talk message since then keeps its own indicator.
                if (!speakReplyRef.current) setAnswerAloud(false);
            });
    };

    const cancelPendingWakeup = (): void => {
        const s = stateRef.current;
        if (!s) return;
        const cancelled = cancelScheduledWakeup(s.sessionId);
        if (cancelled === undefined) return;
        addSystemMessage(`(scheduled wakeup cancelled — ${cancelled.reason})`);
        // The race was armed on the wakeup alone; with it gone nothing would
        // ever resolve it, and an armed waiter blocks the next one.
        if (!anyBackgroundPending(s.sessionId)) {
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
        // The session is about to be replaced; its caller re-arms for the new one.
        if (stoppingChainRef.current) return;
        const sessionId = s.sessionId;
        if (!anyBackgroundPending(sessionId)) return;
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

    const send = async (text: string, dictated = false): Promise<void> => {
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

        const slash = parseSlash(text);
        if (slash) {
            if (streamingRef.current && waitsForChain(slash)) {
                queueRef.current.push({ kind: "slash", id: newChatItemId(), text });
                syncQueueDisplay();
                return;
            }
            await runSlash(text);
            // The abort above disarmed the waiter; a slash command must not strand
            // a pending ScheduleWakeup or a running subagent's auto-wake.
            void armBackgroundWakeup();
            return;
        }

        if (text.trimStart().startsWith("!")) {
            // Mid-turn it waits for the turn: running now would take over the
            // turn's abort controller and streaming flag.
            if (streamingRef.current) {
                queueRef.current.push({ kind: "bang", id: newChatItemId(), text });
                syncQueueDisplay();
                return;
            }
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
            void armBackgroundWakeup();
            return;
        }
        if (promptHook.context && promptHook.context.length > 0) {
            expanded = `${promptHook.context}\n\n${expanded}`;
        }
        if (dictated) expanded = withDictationNote(expanded);

        if (streamingRef.current) {
            // Hold the message out of `items` until it's actually drained —
            // otherwise streaming output below it would push it up the
            // transcript. The pinned panel above the input shows it instead.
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
        await sendNow(expanded, pasted.images, hasUltrathink(text));
    };

    const openAgent = (tab: string): void => {
        // An agent keeps the list's keys with the cursor on it; back in main,
        // ↑↓ are history again.
        setListFocused(tab !== "main");
        setHighlightedAgent(tab);
        switchAgent(tab);
    };

    // With an agent open, a typed message is for that agent: it joins at its
    // next step, or resumes it when it has finished. Slash and `!` commands are
    // the app's, so they switch back to the main chat first: their output lands
    // there, and /resume or /rewind replace what it shows.
    const submit = (text: string, dictated = false): void => {
        jumpToBottom();
        if (viewed && (parseSlash(text) || text.trimStart().startsWith("!"))) openAgent("main");
        else if (viewed) {
            recordHistory(text);
            const error = steerSubagent(viewed.id, text);
            setError(error.length > 0 ? error : null);
            return;
        }
        void send(text, dictated);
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
        const session = sessionRef.current;
        const p = providerRef.current;
        if (!s || !session || !p) return;
        if (streamingRef.current || idleCompactRef.current !== null) return;
        const ctrl = new AbortController();
        idleCompactRef.current = ctrl;
        try {
            const result = await runIdleCompact({
                state: s,
                session,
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
                setUsedTokens(requestTokens(s));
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

    if (welcome !== null) {
        return (
            <WelcomeScreen
                rows={termRows}
                width={heroWidth(termCols)}
                steps={welcome.steps}
                current={welcome.current}
                lines={welcome.lines}
            >
                {pendingPicker ? (
                    <Picker
                        payload={pendingPicker.payload}
                        onRespond={pendingPicker.respond}
                        compact={pendingPicker.compact === true}
                        maxVisible={welcomeFit(termRows).listRows}
                    />
                ) : pendingKeyPrompt ? (
                    <KeyPrompt
                        payload={pendingKeyPrompt.payload}
                        onRespond={pendingKeyPrompt.respond}
                    />
                ) : (
                    <Box marginBottom={1}>
                        <Text dimColor>One moment…</Text>
                    </Box>
                )}
            </WelcomeScreen>
        );
    }

    const shownQueue: readonly QueuedDisplayItem[] = viewed
        ? viewed.mailbox.queued().map((m) => ({ id: m.id, text: m.text }))
        : queuedDisplay;

    const showHome =
        viewed === undefined &&
        items.length === 0 &&
        aside === null &&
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
        <Screen
            rows={Math.max(1, termRows - 1)}
            paneRef={paneRef}
            hero={
                showHome
                    ? {
                          width: heroWidth(termCols),
                          below: (
                              <HomeBelow
                                  cwd={prettyCwd()}
                                  branch={gitInfo?.branch ?? null}
                                  recents={homeRecents}
                                  recentsLoaded={homeRecentsLoaded}
                                  tip={homeTip}
                                  version={pkg.version}
                                  inputEmpty={currentInput.length === 0}
                                  onResume={(id) => {
                                      void loadSession(id).catch((e) => {
                                          setError(
                                              `resume failed: ${e instanceof Error ? e.message : String(e)}`,
                                          );
                                      });
                                  }}
                              />
                          ),
                      }
                    : undefined
            }
            footer={
                <>
                    <StatusBar
                        columns={termCols}
                        cwd={prettyCwd()}
                        {...statusCost(
                            providerId,
                            sessionCost,
                            cfgRef.current.ui?.showApiEquivalentCost,
                        )}
                        branch={gitInfo?.branch ?? null}
                        dirty={gitInfo?.dirty ?? false}
                        updateStatus={updateStatus}
                        plan={plan}
                        planOnly={showHome}
                    />
                    {agentTasks.length > 0 && (
                        <SubagentTabBar
                            tasks={agentTasks}
                            openTab={selectedAgent}
                            highlighted={highlightedAgent}
                            onHighlight={setHighlightedAgent}
                            onOpen={openAgent}
                            onKill={killSubagent}
                            pendingKill={pendingKill}
                            onPendingKill={setPendingKill}
                            // A picker open in the input owns the arrows.
                            focused={listFocused && !mentionOpen && !slashOpen && !emojiOpen}
                            onFocusBack={() => setListFocused(false)}
                        />
                    )}
                </>
            }
            pane={
                showHome ? (
                    <HomeHero />
                ) : (
                    <Chat
                        // Lines cut to the width read it while rendering, so a
                        // new width draws everything afresh.
                        key={termCols}
                        columns={termCols}
                        paneRows={paneRows}
                        items={shownItems}
                        streamingText={viewed ? viewedTranscript.streamingText : streamingText}
                        streaming={
                            shownStreaming &&
                            !pendingPrompt &&
                            !pendingUserQuestion &&
                            !pendingPicker &&
                            !pendingConfigEditor &&
                            !pendingKeyPrompt
                        }
                        verbose={verbose}
                        jumpToken={jumpToken}
                    />
                )
            }
        >
            <>
                {error !== null && (
                    <Box marginBottom={1} paddingLeft={TEXT_COLUMN} paddingRight={EDGE_MARGIN}>
                        <Text color={theme.danger}>error: {error}</Text>
                    </Box>
                )}
                {viewed && stopArmed === viewed.id && viewed.status === "running" && (
                    <Box marginBottom={1} paddingLeft={TEXT_COLUMN} paddingRight={EDGE_MARGIN}>
                        <Text color={theme.warning}>
                            Press Ctrl+C again to stop this agent ({viewed.id})
                        </Text>
                    </Box>
                )}
                {viewed && viewed.mailbox.rejected().length > 0 && (
                    <Box
                        flexDirection="column"
                        marginBottom={1}
                        paddingLeft={TEXT_COLUMN}
                        paddingRight={EDGE_MARGIN}
                    >
                        {viewed.mailbox.rejected().map((m) => (
                            <Text key={m.id} color={theme.danger}>
                                ↳ {m.text} — {m.rejection}
                            </Text>
                        ))}
                    </Box>
                )}
                {shownQueue.length > 0 && (
                    <QueuedMessage
                        text={shownQueue.map((q) => q.text).join("\n")}
                        hint={
                            viewed ? "sent at its next step" : "sent at the next step · ↑ to edit"
                        }
                    />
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
                ) : aside ? (
                    <AsidePanel
                        aside={aside}
                        columns={termCols}
                        rows={termRows}
                        onClose={closeAside}
                    />
                ) : null}
                {!promptOpen && (
                    <>
                        {mentionOpen && (
                            <MentionPicker matches={mentionMatches} activeIndex={mentionActive} />
                        )}
                        {emojiOpen && (
                            <EmojiPicker matches={emojiMatches} activeIndex={emojiActive} />
                        )}
                    </>
                )}
                {/* Hidden, not unmounted, while a prompt waits: the draft lives
                    in ChatInput's state and unmounting it threw the draft away. */}
                <Box flexDirection="column" display={promptOpen ? "none" : "flex"}>
                    <ChatInput
                        ref={chatInputRef}
                        onSubmit={submit}
                        // A stop confirm takes a bare `y`; it must not
                        // also land in the draft.
                        disabled={pendingKill !== null || promptOpen}
                        killLineDisabled={listFocused}
                        submitDisabled={listFocused}
                        arrowsDisabled={listFocused}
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
                        historyDisabled={showHome || listFocused}
                        // ↓ with no newer history to step to moves into
                        // the agent list, at its top row.
                        {...(agentTasks.length > 0
                            ? {
                                  onDownPastEnd: () => {
                                      setHighlightedAgent("main");
                                      setListFocused(true);
                                  },
                              }
                            : {})}
                        // ↑ pulls the queue on screen: the open agent's
                        // mailbox, or the main chat's.
                        onUnqueue={viewed ? () => unqueueSteers(viewed.id) : popQueuedForEdit}
                        suggestion={viewed ? null : suggestion.text}
                        onSuggestionAccept={() => dispatchSuggestion({ type: "accept" })}
                        onSuggestionDismiss={() => dispatchSuggestion({ type: "dismiss" })}
                        onPasteText={pasteText}
                        onClipboardPaste={pasteClipboardImage}
                        voice={voiceSetup}
                        onVoiceCancel={stopRunning}
                        onVoiceMessage={(talk) => {
                            handsFreeChainRef.current = true;
                            if (!talk && !isSpokenModeOn()) return;
                            speakReplyRef.current = true;
                            setAnswerAloud(true);
                        }}
                        answerAloud={answerAloud}
                        alwaysAloud={spokenMode}
                        barColor={theme[MODE_ROLE[mode]]}
                        {...(showHome ? { width: heroWidth(termCols) } : {})}
                        {...(slashOpen && !promptOpen
                            ? {
                                  header: (
                                      <SlashPicker
                                          matches={slashMatches}
                                          activeIndex={slashActive}
                                          query={(slashQuery ?? "/").slice(1)}
                                      />
                                  ),
                              }
                            : {})}
                        footer={
                            <ComposerStatus
                                width={
                                    (showHome ? heroWidth(termCols) : termCols) - PANEL_CHROME_COLS
                                }
                                mode={mode}
                                providerId={providerId}
                                modelLabel={modelLabel}
                                contextPct={
                                    showHome
                                        ? null
                                        : contextPct(
                                              usedTokens,
                                              contextWindow,
                                              cfgRef.current.compact?.threshold ??
                                                  DEFAULT_COMPACT_THRESHOLD,
                                          )
                                }
                                streaming={streaming}
                                queuedCount={queuedCount}
                                bgTaskCount={bgTaskCount}
                                monitorCount={monitorCount}
                                goalSince={goalSince}
                            />
                        }
                    />
                </Box>
            </>
        </Screen>
    );
};
