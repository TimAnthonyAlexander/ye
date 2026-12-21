import type { Config } from "../config/index.ts";
import { ensureSelectedMemory } from "../memory/index.ts";
import { decide } from "../permissions/index.ts";
import type { Message, Provider, ReasoningDetail, ToolCallRequest } from "../providers/index.ts";
import type { SessionHandle } from "../storage/index.ts";
import { memorySelectedEvent } from "../storage/memoryPick.ts";
import { assembleToolPool, getTool, type ToolResult, type TurnState } from "../tools/index.ts";
import { applyArgAliases } from "../tools/argAliases.ts";
import { refreshMcp, waitForMcp } from "../mcp/manager.ts";
import { narrowAllowedTools } from "../tools/pool.ts";
import { normalizePathArg } from "../tools/paths.ts";
import { resolveToolAlias } from "../tools/toolAliases.ts";
import { clearSkillScope, getSkillScope } from "../skills/scope.ts";
import {
    getBackgroundManager,
    formatBackgroundNotice,
    ranForMs,
} from "../tools/bash/background.ts";
import { getBackgroundSubagentManager } from "../subagents/background.ts";
import { getMonitorManager, monitorCompletionNotice } from "../monitors/index.ts";
import { assemble } from "./assemble.ts";
import { type CollectedToolCall } from "./dispatch.ts";
import { transcriptable, type Event, type StopReason } from "./events.ts";
import { changedFilesNote } from "./changedFiles.ts";
import { gitStatusNote } from "./gitStatus.ts";
import { addNote } from "./notes.ts";
import { saveSeenFiles } from "./seenFiles.ts";
import { stoppedTurnNote, type StoppedTurn } from "./stoppedTurn.ts";
import { systemNote } from "./systemNote.ts";
import { runModelCallWithRecovery } from "./recovery.ts";
import { capturePinnedUpstream, resolveProviderOptions } from "./routing.ts";
import { runShapers } from "./shapers/index.ts";
import { resetShapingFlags, type SessionState } from "./state.ts";
import { usesSmallPrompt } from "./systemPrompt.ts";
import { executeToolCalls } from "./executeToolCalls.ts";
import {
    evaluateBudgetStop,
    evaluateStop,
    PLAN_APPROVED_REMINDER,
    PLAN_START_REMINDER,
    shouldNudgePlanStart,
} from "./stop.ts";
import { loadSessionUsage } from "../storage/usage.ts";
import { detectGhostWait } from "./ghostWait.ts";
import { anyBackgroundPending } from "./backgroundWakeup.ts";
import {
    applyGoalCheck,
    type GoalOutcome,
    judgeGoal,
    recordIdleCheck,
    STALLED_REASON,
} from "./goal.ts";
import { drainDueWakeup, scheduledWakeupNotice } from "./scheduledWakeup.ts";
import {
    clearVerifyChain,
    effectiveVerify,
    formatVerifyReminder,
    recordToolWrite,
    runVerification,
    shouldVerify,
    useVerifyContinuation,
} from "./verify.ts";

export interface TurnDeps {
    readonly provider: Provider;
    readonly config: Config;
    readonly session: SessionHandle;
    readonly state: SessionState;
    readonly turnState: TurnState;
    readonly turnIndex: number;
    readonly maxTurns: number;
    readonly signal: AbortSignal;
    // Injectable so budget tests can supply a spend figure without writing to
    // the real ~/.ye/usage.jsonl.
    readonly loadSpentUsd?: (sessionId: string) => Promise<number>;
}

const MAX_CUTOFF_CONTINUES = 2;
const OUTPUT_CUTOFF_REMINDER = systemNote(
    "Your last reply was cut off at the output token limit before it finished, so any tool call you were writing was lost and nothing ran. Continue from where you stopped. Keep each reply well under the limit: think less per step, and write a large file in parts (Write the first part, then Edit to append the rest).",
);

const buildAssistantMessage = (
    text: string,
    toolCalls: readonly CollectedToolCall[],
    reasoningDetails?: readonly ReasoningDetail[],
): Message => {
    const reasoning =
        reasoningDetails && reasoningDetails.length > 0
            ? { reasoning_details: reasoningDetails }
            : {};
    if (toolCalls.length === 0) {
        return { role: "assistant", content: text, ...reasoning };
    }
    const tool_calls: ToolCallRequest[] = toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) },
    }));
    return {
        role: "assistant",
        content: text.length > 0 ? text : null,
        tool_calls,
        ...reasoning,
    };
};

// Render a tool result into the string the model sees as the tool message
// content. Free-form text tools (Read/Bash/Grep/Edit) MUST return a string so
// it passes through the first branch unchanged — going through JSON.stringify
// would double-escape backslashes/quotes and turn real newlines into `\n`
// escape sequences, leaving the model unable to count escape-prone characters
// reliably. The fallback only fires for tools whose value is a small bag of
// known-clean fields (e.g. Glob's `{ paths, truncated }`).
export const renderToolResult = (result: ToolResult): string => {
    if (!result.ok) return `Error: ${result.error}`;
    if (typeof result.value === "string") return result.value;
    return JSON.stringify(result.value);
};

const isToolReadOnly = (toolName: string): boolean => {
    const t = getTool(toolName);
    return Boolean(t?.annotations.readOnlyHint);
};

// One full 9-step turn. Yields Event values to the caller. Mutates `state`
// across turns within a session. The caller (queryLoop) drives turns until
// turn.end fires with a non-loop stop reason.
export async function* runTurn(deps: TurnDeps): AsyncGenerator<Event, StopReason> {
    const { provider, config, session, state, turnState, turnIndex, maxTurns, signal } = deps;

    // Recorded, so a resume keeps it: without it the model never learns it was
    // stopped and tries the same thing again on the next prompt.
    async function* endStopped(stopped: StoppedTurn): AsyncGenerator<Event, StopReason> {
        await addNote(state, session, stoppedTurnNote(stopped));
        const cancelEvent: Event = { type: "turn.end", stopReason: "user_cancel" };
        await saveSeenFiles(state, session);
        yield cancelEvent;
        await session.appendEvent(transcriptable(cancelEvent));
        clearSkillScope(state.sessionId);
        clearVerifyChain(state.sessionId);
        return "user_cancel";
    }

    // Reset per-turn flags. Capture (then clear) the plan-just-approved flag
    // before the tool loop can re-set it: it must reflect the *previous* turn's
    // approval, so acting on it this turn signals a stall after acceptance.
    const planAcceptedComingIn = state.planJustAccepted === true;
    state.planJustAccepted = false;
    state.compactedThisTurn = false;
    resetShapingFlags(state);
    // Monotonic counter — used by Edit/Write to scope file checkpoints. Each
    // turn (across all user prompts in this session) gets a unique value.
    state.globalTurnIndex += 1;

    yield { type: "turn.start", turnIndex };
    await session.appendEvent({ type: "turn.start", turnIndex });

    // Budget gate. Runs ahead of every model call this turn could make —
    // including the auto-memory selection call below — so the cap is never
    // crossed by the very call that discovers it.
    const budgetCap = config.budget?.maxUsd;
    if (budgetCap !== undefined) {
        const loadSpent =
            deps.loadSpentUsd ??
            (async (sid: string) => (await loadSessionUsage(sid)).totals.costUsd);
        const budgetMessage = evaluateBudgetStop({
            maxUsd: budgetCap,
            spentUsd: await loadSpent(state.sessionId),
        });
        if (budgetMessage !== null) {
            const budgetEvent: Event = {
                type: "turn.end",
                stopReason: "budget_exhausted",
                message: budgetMessage,
            };
            yield budgetEvent;
            await session.appendEvent(transcriptable(budgetEvent));
            clearSkillScope(state.sessionId);
            clearVerifyChain(state.sessionId);
            return "budget_exhausted";
        }
    }

    // Auto-memory: populate once per session, gated on a non-empty user query.
    if (state.selectedMemory === null) {
        const lastUser = [...state.history].reverse().find((m) => m.role === "user");
        const queryText = lastUser && typeof lastUser.content === "string" ? lastUser.content : "";
        if (queryText.length > 0) {
            state.selectedMemory = await ensureSelectedMemory({
                projectId: state.projectId,
                sessionId: state.sessionId,
                query: queryText,
                provider,
                config,
            });
            await session.appendEvent(memorySelectedEvent(state.selectedMemory));
        }
    }

    // The plan was accepted during the previous turn. Say so before the model
    // call, not after it stalls: the ExitPlanMode tool result the model reads
    // back records a *requested* prompt, never the user's answer.
    if (planAcceptedComingIn) {
        await addNote(state, session, PLAN_APPROVED_REMINDER);
    }

    // Drain completed background bash tasks and inject their output into
    // history so the model sees them at the start of this turn.
    const bgMgr = getBackgroundManager(state.sessionId);
    for (const task of bgMgr.drainCompleted()) {
        await addNote(state, session, systemNote(formatBackgroundNotice(task, ranForMs(task))));
    }

    // Drain completed background subagents and inject their summaries. State the
    // liveness explicitly — whether it finished or died, and how many are still
    // running — so a dead subagent can never leave the model waiting on a ghost.
    const subagentMgr = getBackgroundSubagentManager(state.sessionId);
    for (const note of subagentMgr.drainUserNotes()) {
        await addNote(state, session, systemNote(note));
    }
    for (const task of subagentMgr.drainCompleted()) {
        const durationMs = ranForMs(task);
        const stillRunning = subagentMgr.runningCount();
        const runningNote =
            stillRunning === 0
                ? "0 background subagents are running now — none left to wait for."
                : `${stillRunning} background subagent${stillRunning === 1 ? "" : "s"} still running.`;
        let body: string;
        if (task.status === "completed") {
            body =
                `Background subagent ${task.id} (${task.kind}) completed after ${durationMs}ms and is no longer running. ` +
                `It can be resumed with SendMessage if more work on it is needed.\n${task.summary}`;
        } else if (task.stoppedByUser) {
            body =
                `The user stopped background subagent ${task.id} (${task.kind}) themselves after ${durationMs}ms; it will send no result. ` +
                `Don't restart it or redo its task unless the user asks.`;
        } else {
            const reason = task.error || "no details";
            body =
                `Background subagent ${task.id} (${task.kind}) ${task.status} after ${durationMs}ms — it is now 100% gone and will send NO result. ` +
                `Do not wait on it. If its task still needs doing, start a fresh subagent. Reason: ${reason}`;
        }
        await addNote(state, session, systemNote(`${body}\n${runningNote}`));
    }

    // Drain finished monitors. The notice carries the outcome verbatim because
    // the outcome is what the model gets wrong: gave_up says only that the
    // condition was never observed true, never that the watched job failed.
    const monitorMgr = getMonitorManager(state.sessionId);
    for (const task of monitorMgr.drainCompleted()) {
        await addNote(state, session, systemNote(monitorCompletionNotice(task)));
    }

    // A ScheduleWakeup timer that came due. Removed only once due, so a turn the
    // user started earlier leaves a pending one for the background race.
    const wakeup = drainDueWakeup(state.sessionId);
    if (wakeup !== undefined) {
        await addNote(state, session, systemNote(scheduledWakeupNotice(wakeup)));
    }

    const gitNote = await gitStatusNote(state, config, turnIndex === 0);
    if (gitNote !== null) await addNote(state, session, gitNote);

    const changed = await changedFilesNote(turnState, state.projectRoot);
    if (changed !== null) await addNote(state, session, changed);

    // MCP servers connect in the background from launch. A prompt sent before
    // they finish waits for that first round (each bounded by MCP_TIMEOUT), so
    // the first turn does not run without the tools the user configured. A
    // server added since launch (`claude mcp add`, a config edit) starts here
    // and is waited for the same way, so it needs no restart.
    refreshMcp();
    await waitForMcp(signal);

    // A skill invoked on an earlier turn of this chain narrows the tool pool and
    // may pin a model until the chain ends.
    const skillScope = getSkillScope(state.sessionId);
    const activeModel = skillScope?.model ?? state.activeModel ?? config.defaultModel.model;

    // Step 3: assemble. Step 4: shapers (Budget Reduction → ... → Auto-Compact),
    // which may clamp the reply budget and/or rewrite state.history. Shapers
    // yield shaper.applied events as they fire.
    const initialMessages = await assemble({
        state,
        model: activeModel,
        providerId: provider.id,
    });
    const shaperGen = runShapers({
        state,
        initialMessages,
        provider,
        config,
        model: activeModel,
    });
    let messages: Message[];
    let budget;
    while (true) {
        const next = await shaperGen.next();
        if (next.done) {
            messages = next.value.messages;
            budget = next.value.budget;
            break;
        }
        yield next.value;
        await session.appendEvent(transcriptable(next.value));
    }

    // Step 5 + start of step 6: model call + tool-call collection.
    const webSearchAvailable =
        provider.capabilities.serverSideWebSearch ||
        (config.webTools?.searchFallback ?? "duckduckgo") !== "off";
    const allowedTools = narrowAllowedTools(state.allowedTools, skillScope?.allowedTools);
    const tools = assembleToolPool({
        mode: state.mode,
        rules: [...(config.permissions?.rules ?? []), ...state.sessionRules],
        webSearchAvailable,
        headless: state.headless,
        omitMcp: usesSmallPrompt({
            providerId: provider.id,
            model: activeModel,
            contextWindow: state.contextWindow,
        }),
        ...(allowedTools ? { allowedTools } : {}),
        ...(skillScope?.disallowedTools ? { disallowedTools: skillScope.disallowedTools } : {}),
    });
    const providerOptions = resolveProviderOptions(config, state, activeModel);
    const leadingSystem: string[] = [];
    for (const m of messages) {
        if (m.role !== "system" || typeof m.content !== "string") break;
        leadingSystem.push(m.content);
    }
    if (state.parentSessionId === undefined && leadingSystem.length > 0) {
        state.lastRequest = {
            systemPrompt: leadingSystem,
            tools: tools.map((t) => t.name),
            model: activeModel,
            ...(providerOptions.effort !== undefined ? { effort: providerOptions.effort } : {}),
        };
    }
    const recoveryGen = runModelCallWithRecovery({
        state,
        config,
        initialProvider: provider,
        initialModel: activeModel,
        budget,
        initialMessages: messages,
        tools,
        signal,
        providerOptions,
    });

    let modelText = "";
    let toolCalls: readonly CollectedToolCall[] = [];
    let reasoningDetails: readonly ReasoningDetail[] | undefined;
    let cutOff = false;
    // What was in flight, for the note a stop leaves (stoppedTurn.ts).
    let reasoning = "";
    let writing: string | undefined;

    while (true) {
        const next = await recoveryGen.next();
        if (next.done) {
            const out = next.value;
            cutOff = out.result.stopReason === "max_tokens";
            modelText = out.result.text;
            toolCalls = out.result.toolCalls;
            reasoningDetails = out.result.reasoningDetails;
            // Persist any model/provider switch the recovery layer decided so
            // the rest of the turn (and the next turn) sees the new state.
            if (out.finalModel !== activeModel) {
                state.activeModel = out.finalModel;
            }
            // For sticky routing: pin this model to whichever upstream served
            // the first turn. Subsequent turns will route there explicitly.
            if (out.result.usage?.upstream) {
                capturePinnedUpstream(state, config, out.finalModel, out.result.usage.upstream);
            }
            if (out.result.stopReason === "error") {
                const errorEvent: Event = {
                    type: "turn.end",
                    stopReason: "error",
                    ...(out.result.error !== undefined ? { error: out.result.error } : {}),
                };
                yield errorEvent;
                await session.appendEvent(transcriptable(errorEvent));
                clearSkillScope(state.sessionId);
                clearVerifyChain(state.sessionId);
                return "error";
            }
            if (out.result.stopReason === "abort") {
                // The text the user saw stays as the reply; calls that never ran
                // do not, since they have no results. Replay builds the same.
                if (out.result.text.length > 0 || out.result.reasoningDetails !== undefined) {
                    state.history.push(
                        buildAssistantMessage(out.result.text, [], out.result.reasoningDetails),
                    );
                }
                return yield* endStopped({
                    reasoning,
                    ...(writing !== undefined ? { writing } : {}),
                    unrun: out.result.toolCalls,
                });
            }
            break;
        }
        if (next.value.type === "model.reasoning") {
            reasoning = (reasoning + next.value.delta).slice(-4000);
        } else if (next.value.type === "model.toolCall.starting") {
            writing = next.value.name;
        } else if (next.value.type === "model.toolCall") {
            writing = undefined;
        }
        yield next.value;
        if (next.value.type !== "model.toolCall.starting") {
            await session.appendEvent(transcriptable(next.value));
        }
    }

    // Append assistant message to history (may have content + tool_calls).
    const assistantMessage = buildAssistantMessage(modelText, toolCalls, reasoningDetails);
    state.history.push(assistantMessage);

    // Steps 7 + 8: permission gate + tool execution.
    // Read-only tools that the gate allows fan out via Promise.all up front;
    // everything else (state-modifying tools, prompts, denies, AskUserQuestion)
    // runs in the sequential loop below. AskUserQuestion is read-only-annotated
    // but its result triggers an interactive userQuestion.prompt, so it stays
    // sequential.
    // Fold Claude Code's tool and parameter names onto ours, then resolve
    // relative path args, before anything reads them — so the gate, hooks, the
    // tool and the transcript all name the same tool and file. History keeps
    // the model's verbatim call.
    // A rename must not reach a tool this turn's pool withheld (a skill's
    // disallowedTools, headless, PLAN): such a call keeps the model's own name
    // and fails as an unknown tool, exactly as it would have without aliasing.
    const offered = new Set(tools.map((t) => t.name));
    const gatedToolCalls = toolCalls.map((call) => {
        const renamed = resolveToolAlias(call, state.sessionId);
        const target =
            renamed.name !== call.name && renamed.name !== "TaskStop" && !offered.has(renamed.name)
                ? call
                : renamed;
        return normalizePathArg(applyArgAliases(target), state.projectRoot);
    });

    const runsInParallel = (call: (typeof gatedToolCalls)[number]): boolean =>
        isToolReadOnly(call.name) &&
        call.name !== "AskUserQuestion" &&
        decide({
            toolCall: { id: call.id, name: call.name, args: call.args },
            mode: state.mode,
            rules: [...(config.permissions?.rules ?? []), ...state.sessionRules],
            isReadOnly: true,
            heuristicGating: config.permissions?.heuristicGating,
        }).kind === "allow";

    // The calls run in the order the model wrote them. Consecutive reads run
    // in parallel, but a read after a write waits for it: run all at once, an
    // `Edit, Read` batch read the file as it was before the edit.
    const segments: { calls: typeof gatedToolCalls; parallel: boolean }[] = [];
    for (const call of gatedToolCalls) {
        const parallel = runsInParallel(call);
        const last = segments[segments.length - 1];
        if (last !== undefined && last.parallel === parallel) last.calls.push(call);
        else segments.push({ calls: [call], parallel });
    }

    for (const segment of segments) {
        const toolGen = executeToolCalls({
            toolCalls: segment.calls,
            session,
            state,
            turnState,
            config,
            provider,
            activeModel,
            signal,
            parallelIds: new Set(segment.parallel ? segment.calls.map((c) => c.id) : []),
        });
        while (true) {
            const next = await toolGen.next();
            if (next.done) break;
            if (next.value.type === "tool.end") {
                recordToolWrite(state.sessionId, next.value.name, next.value.result.ok);
            }
            yield next.value;
        }
    }

    // Stopped while the tools ran: the chain is over, so no verify or goal
    // check, and the model must learn what it was doing when it was stopped.
    if (signal.aborted) {
        return yield* endStopped({ reasoning: "", running: toolCalls });
    }

    if (state.goal !== undefined && toolCalls.length > 0) state.goal.workSinceCheck += 1;

    // Step 9: stop condition check. null from evaluateStop means "continue".
    let stopReason: StopReason =
        evaluateStop({
            state,
            turnIndex,
            maxTurns,
            hadToolCalls: toolCalls.length > 0,
        }) ?? "continue";

    // A plan was approved last turn and the model just acknowledged instead of
    // executing. Inject a start-now nudge and keep looping (once — the flag was
    // already cleared at turn top, so a repeat stall ends normally).
    if (shouldNudgePlanStart(planAcceptedComingIn, stopReason)) {
        await addNote(state, session, PLAN_START_REMINDER);
        stopReason = "continue";
    }

    // A reply cut off at the output limit is not a finished answer: any tool
    // call still being written was lost, so ending the chain here left the
    // work silently undone. Tell the model and continue, twice in a row at
    // most, so a model that keeps overrunning cannot loop.
    if (cutOff && stopReason === "end_turn") {
        const inARow = (state.outputCutoffsInARow ?? 0) + 1;
        state.outputCutoffsInARow = inARow;
        if (inARow <= MAX_CUTOFF_CONTINUES) {
            await addNote(state, session, OUTPUT_CUTOFF_REMINDER);
            const notice: Event = {
                type: "recovery.retry",
                attempt: inARow,
                kind: "output_limit",
                action: "continued",
            };
            yield notice;
            await session.appendEvent(transcriptable(notice));
            stopReason = "continue";
        }
    } else if (!cutOff) {
        state.outputCutoffsInARow = 0;
    }

    // The model said it is waiting but nothing is actually running. Nudge it:
    // either the work is done (report it) or verification is missing (spawn it).
    if (stopReason === "end_turn" && !state.ghostWaitFiredThisPrompt) {
        const ghostNudge = detectGhostWait(modelText, toolCalls, state, provider.id);
        if (ghostNudge !== null) {
            state.ghostWaitFiredThisPrompt = true;
            state.ghostWaitSuppressNext = true;
            // Not recorded: queryLoop takes it back out when the reply to it is
            // a bare acknowledgement.
            state.history.push({ role: "user", content: ghostNudge });
            stopReason = "continue";
        }
    }

    // Post-edit verification: once per chain, at the moment the model would
    // stop. Running it per tool call would run the test suite on every Edit.
    // Main chain only — parentSessionId marks a subagent run, and every
    // explore/general subagent ending its chain would otherwise fire the whole
    // lint+test suite, several times per parent turn.
    const verify = effectiveVerify(config, state.projectRoot);
    if (
        stopReason === "end_turn" &&
        state.parentSessionId === undefined &&
        shouldVerify(verify, state.sessionId)
    ) {
        const outcome = await runVerification({
            verify,
            cwd: state.projectRoot,
            signal,
        });
        if (outcome.kind === "failed") {
            const retry = useVerifyContinuation(state.sessionId);
            await addNote(state, session, formatVerifyReminder(outcome.failure, !retry));
            if (retry) stopReason = "continue";
        }
    }

    // A /goal keeps the main chain going until a separate model judges it met.
    // Background work defers the check: its result wakes the chain, and the
    // check runs when that chain stops.
    const goal = state.goal;
    if (
        stopReason === "end_turn" &&
        state.parentSessionId === undefined &&
        goal !== undefined &&
        !goal.paused &&
        !anyBackgroundPending(state.sessionId)
    ) {
        let outcome: GoalOutcome | null;
        if (!recordIdleCheck(goal)) {
            outcome = { status: "stalled", reason: STALLED_REASON, continueChain: false };
        } else {
            const check = await judgeGoal({
                provider,
                config,
                activeModel: state.activeModel ?? activeModel,
                condition: goal.condition,
                history: state.history,
                sessionId: state.sessionId,
                projectId: state.projectId,
                signal,
            });
            outcome = signal.aborted ? null : applyGoalCheck(state, check);
        }
        if (outcome !== null) {
            const update: Event = {
                type: "goal.update",
                status: outcome.status,
                condition: goal.condition,
                reason: outcome.reason,
            };
            yield update;
            await session.appendEvent(transcriptable(update));
            if (outcome.note !== undefined) await addNote(state, session, outcome.note);
            if (outcome.continueChain) stopReason = "continue";
        }
    }

    if (stopReason !== "continue") {
        clearSkillScope(state.sessionId);
        clearVerifyChain(state.sessionId);
    }

    // A cap the user set stops the chain mid-task; say so, or it reads as a crash.
    const turnEnd: Event =
        stopReason === "max_turns" && state.parentSessionId === undefined
            ? {
                  type: "turn.end",
                  stopReason,
                  message: `Stopped at the turn limit of ${maxTurns} model calls (maxTurns.master). Send a message to continue.`,
              }
            : { type: "turn.end", stopReason };
    await saveSeenFiles(state, session);
    yield turnEnd;
    await session.appendEvent(transcriptable(turnEnd));

    return stopReason;
}
