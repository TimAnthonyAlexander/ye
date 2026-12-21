import type { Config } from "../config/index.ts";
import { runEventHooks } from "../hooks/index.ts";
import { toolResultMessage } from "../images/messages.ts";
import {
    decide,
    promptUnavailableDenial,
    USER_DENIED,
    type PromptUnavailableReason,
} from "../permissions/index.ts";
import { planExitMode } from "../permissions/modes.ts";
import type {
    PermissionPromptPayload,
    PromptReason,
    PromptResponse,
    ToolCall,
} from "../permissions/index.ts";
import type { Provider } from "../providers/index.ts";
import type { SessionHandle } from "../storage/index.ts";
import {
    getTool,
    unknownToolError,
    isRequestModeFlip,
    isUserQuestion,
    type SubagentToolContext,
    type ToolContext,
    type ToolQuestion,
    type ToolResult,
    type TurnState,
} from "../tools/index.ts";
import { deferred } from "./deferred.ts";
import { type CollectedToolCall } from "./dispatch.ts";
import { transcriptable, type Event, type ToolRefusal } from "./events.ts";
import { renderToolResult } from "./turn.ts";
import { recordDenial, resetDenialTrail, type SessionState } from "./state.ts";

// A tool that throws fails its own call, not the turn: re-thrown, one bad write
// ended a whole subagent, and the model never saw the error to fix it.
const thrownResult = (error: unknown): ToolResult => ({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
});

const isToolReadOnly = (toolName: string): boolean => {
    const t = getTool(toolName);
    return Boolean(t?.annotations.readOnlyHint);
};

// Where no human can answer a prompt, a would-prompt decision is a deny decided
// here, once, with a message that says so — not a prompt event that the
// headless pump and the subagent isolate each answer "deny" to, which the model
// then read as the user refusing.
export const promptUnavailable = (
    config: Config,
    state: SessionState,
): PromptUnavailableReason | null => {
    if (state.parentSessionId !== undefined) return "subagent";
    if (state.headless) return "headless";
    if (config.permissions?.denyInsteadOfPrompting === true) return "config";
    return null;
};

export interface ExecuteToolCallsDeps {
    readonly toolCalls: readonly CollectedToolCall[];
    readonly session: SessionHandle;
    readonly state: SessionState;
    readonly turnState: TurnState;
    readonly config: Config;
    readonly provider: Provider;
    readonly activeModel: string;
    readonly signal: AbortSignal;
    readonly parallelIds: ReadonlySet<string>;
    // Injectable so tests can supply a fake without globally mocking the
    // permissions module — Bun's mock.module is process-global and leaks into
    // other test files (it was clobbering permissions/decide.test.ts).
    readonly decide?: typeof decide;
}

export async function* executeToolCalls(deps: ExecuteToolCallsDeps): AsyncGenerator<Event, void> {
    const {
        toolCalls,
        session,
        state,
        turnState,
        config,
        provider,
        activeModel,
        signal,
        parallelIds,
    } = deps;
    const decideImpl = deps.decide ?? decide;

    const parallelResults = new Map<string, ToolResult>();
    const parallelRefusals = new Map<string, ToolRefusal>();
    if (parallelIds.size > 0) {
        for (const call of toolCalls) {
            if (!parallelIds.has(call.id)) continue;
            const startEvent: Event = {
                type: "tool.start",
                id: call.id,
                name: call.name,
                args: call.args,
            };
            yield startEvent;
            await session.appendEvent(transcriptable(startEvent));
        }

        const parallelSubagentContext: SubagentToolContext | undefined =
            state.parentSessionId === undefined
                ? {
                      projectId: state.projectId,
                      projectRoot: state.projectRoot,
                      parentSessionId: state.sessionId,
                      contextWindow: state.contextWindow,
                      provider,
                      config,
                      parentHistory: state.history,
                      ...(state.lastRequest ? { parentRequest: state.lastRequest } : {}),
                  }
                : undefined;

        type ParallelEvent =
            | {
                  readonly kind: "progress";
                  readonly id: string;
                  readonly lines: readonly string[];
              }
            | {
                  readonly kind: "done";
                  readonly id: string;
                  readonly result: ToolResult;
                  readonly refusal?: ToolRefusal;
              };

        const queue: ParallelEvent[] = [];
        let wakeup = deferred<void>();

        let pending = 0;
        for (const call of toolCalls) {
            if (!parallelIds.has(call.id)) continue;
            pending += 1;
            void (async () => {
                try {
                    const preHook = await runEventHooks(
                        config.hooks,
                        "PreToolUse",
                        {
                            tool_name: call.name,
                            tool_args: call.args,
                            project_dir: state.projectRoot,
                            model: activeModel,
                            context_window: state.contextWindow,
                        },
                        signal,
                    );
                    if (preHook.blocked) {
                        queue.push({
                            kind: "done",
                            id: call.id,
                            result: { ok: false, error: preHook.reason ?? "hook blocked" },
                            refusal: "blocked",
                        });
                        wakeup.resolve();
                        return;
                    }
                    const tool = getTool(call.name);
                    if (!tool) {
                        queue.push({
                            kind: "done",
                            id: call.id,
                            result: { ok: false, error: unknownToolError(call.name) },
                        });
                        wakeup.resolve();
                        return;
                    }
                    const toolCtx: ToolContext = {
                        cwd: state.projectRoot,
                        signal,
                        sessionId: state.sessionId,
                        projectId: state.projectId,
                        turnIndex: state.globalTurnIndex,
                        turnState,
                        history: state.history,
                        provider,
                        config,
                        activeModel,
                        headless: state.headless,
                        log: () => {},
                        emitProgress: (lines) => {
                            queue.push({ kind: "progress", id: call.id, lines });
                            wakeup.resolve();
                        },
                        ...(parallelSubagentContext
                            ? { subagentContext: parallelSubagentContext }
                            : {}),
                    };
                    const result = await tool.execute(call.args, toolCtx);
                    queue.push({ kind: "done", id: call.id, result });
                    wakeup.resolve();
                } catch (error) {
                    queue.push({ kind: "done", id: call.id, result: thrownResult(error) });
                    wakeup.resolve();
                }
            })();
        }

        let completed = 0;
        while (completed < pending) {
            await wakeup.promise;
            wakeup = deferred<void>();
            while (queue.length > 0) {
                const ev = queue.shift()!;
                if (ev.kind === "progress") {
                    yield { type: "tool.progress", id: ev.id, lines: ev.lines };
                } else {
                    parallelResults.set(ev.id, ev.result);
                    if (ev.refusal !== undefined) parallelRefusals.set(ev.id, ev.refusal);
                    completed += 1;
                }
            }
        }
    }

    for (const call of toolCalls) {
        if (parallelIds.has(call.id)) {
            const result = parallelResults.get(call.id);
            if (!result) continue;
            const refusal = parallelRefusals.get(call.id);
            const endEvent: Event = {
                type: "tool.end",
                id: call.id,
                name: call.name,
                result,
                ...(refusal !== undefined ? { refusal } : {}),
            };
            yield endEvent;
            await session.appendEvent(transcriptable(endEvent));
            if (result.ok) {
                const args = call.args as Record<string, unknown> | undefined;
                const filePaths: string[] = [];
                if (args && typeof args["path"] === "string") filePaths.push(args["path"]);
                void runEventHooks(
                    config.hooks,
                    "PostToolUse",
                    {
                        tool_name: call.name,
                        tool_args: call.args,
                        ...(filePaths.length > 0 ? { file_paths: filePaths } : {}),
                        project_dir: state.projectRoot,
                        model: activeModel,
                        context_window: state.contextWindow,
                    },
                    signal,
                );
            }
            state.history.push(toolResultMessage(call.id, result));
            if (state.mode === "PLAN") resetDenialTrail(state);
            continue;
        }
        const toolCall: ToolCall = { id: call.id, name: call.name, args: call.args };
        const gateDecision = decideImpl({
            toolCall,
            mode: state.mode,
            rules: [...(config.permissions?.rules ?? []), ...state.sessionRules],
            isReadOnly: isToolReadOnly(call.name),
            heuristicGating: config.permissions?.heuristicGating,
        });

        const noPrompt = gateDecision.kind === "prompt" ? promptUnavailable(config, state) : null;
        const decision =
            noPrompt === null
                ? gateDecision
                : { kind: "deny" as const, message: promptUnavailableDenial(noPrompt) };

        let allowed = decision.kind === "allow";

        if (decision.kind === "prompt") {
            const d = deferred<PromptResponse>();
            const promptPayload: PermissionPromptPayload = {
                reason: "tool_use",
                toolCall,
                ...(decision.promptReason ? { promptReason: decision.promptReason } : {}),
            };
            const promptEvent: Event = {
                type: "permission.prompt",
                payload: promptPayload,
                respond: (r) => d.resolve(r),
            };
            yield promptEvent;
            await session.appendEvent(transcriptable(promptEvent));
            const response = await d.promise;
            if (response === "allow_session") {
                state.sessionRules.push({ effect: "allow", tool: call.name });
                allowed = true;
            } else if (response === "allow_once") {
                allowed = true;
            } else {
                allowed = false;
            }
        }

        if (decision.kind === "deny") {
            // Already-denied at the gate (rule or PLAN block). Record the result and continue.
            const result: ToolResult = { ok: false, error: decision.message };
            const startEvent: Event = {
                type: "tool.start",
                id: call.id,
                name: call.name,
                args: call.args,
            };
            const endEvent: Event = {
                type: "tool.end",
                id: call.id,
                name: call.name,
                result,
                refusal: "denied",
            };
            yield startEvent;
            await session.appendEvent(transcriptable(startEvent));
            yield endEvent;
            await session.appendEvent(transcriptable(endEvent));
            state.history.push({
                role: "tool",
                tool_call_id: call.id,
                content: renderToolResult(result),
            });
            if (state.mode === "PLAN") recordDenial(state, call.name);
            continue;
        }

        if (!allowed) {
            const result: ToolResult = { ok: false, error: USER_DENIED };
            const startEvent: Event = {
                type: "tool.start",
                id: call.id,
                name: call.name,
                args: call.args,
            };
            const endEvent: Event = {
                type: "tool.end",
                id: call.id,
                name: call.name,
                result,
                refusal: "denied",
            };
            yield startEvent;
            await session.appendEvent(transcriptable(startEvent));
            yield endEvent;
            await session.appendEvent(transcriptable(endEvent));
            state.history.push({
                role: "tool",
                tool_call_id: call.id,
                content: renderToolResult(result),
            });
            continue;
        }

        // Allowed. Execute.
        const tool = getTool(call.name);
        if (!tool) {
            const result: ToolResult = { ok: false, error: unknownToolError(call.name) };
            const startEvent: Event = {
                type: "tool.start",
                id: call.id,
                name: call.name,
                args: call.args,
            };
            const endEvent: Event = { type: "tool.end", id: call.id, name: call.name, result };
            yield startEvent;
            await session.appendEvent(transcriptable(startEvent));
            yield endEvent;
            await session.appendEvent(transcriptable(endEvent));
            state.history.push({
                role: "tool",
                tool_call_id: call.id,
                content: renderToolResult(result),
            });
            continue;
        }

        const startEvent: Event = {
            type: "tool.start",
            id: call.id,
            name: call.name,
            args: call.args,
        };
        yield startEvent;
        await session.appendEvent(transcriptable(startEvent));

        // PreToolUse hook: runs after permission gate, before execution.
        // Blocking (exit 2) skips execution and returns stderr to the model.
        const preHook = await runEventHooks(
            config.hooks,
            "PreToolUse",
            {
                tool_name: call.name,
                tool_args: call.args,
                project_dir: state.projectRoot,
                model: activeModel,
                context_window: state.contextWindow,
            },
            signal,
        );
        if (preHook.blocked) {
            const result: ToolResult = {
                ok: false,
                error: preHook.reason ?? "hook blocked",
            };
            const endEvent: Event = {
                type: "tool.end",
                id: call.id,
                name: call.name,
                result,
                refusal: "blocked",
            };
            yield endEvent;
            await session.appendEvent(transcriptable(endEvent));
            state.history.push({
                role: "tool",
                tool_call_id: call.id,
                content: renderToolResult(result),
            });
            continue;
        }

        const subagentContext: SubagentToolContext | undefined =
            state.parentSessionId === undefined
                ? {
                      projectId: state.projectId,
                      projectRoot: state.projectRoot,
                      parentSessionId: state.sessionId,
                      contextWindow: state.contextWindow,
                      provider,
                      config,
                      parentHistory: state.history,
                      ...(state.lastRequest ? { parentRequest: state.lastRequest } : {}),
                  }
                : undefined;

        // Progress plumbing: tools that wrap a long-running sub-process push
        // current action-line snapshots through emitProgress; we drain those
        // into tool.progress events while tool.execute is in flight.
        const progressQueue: Array<readonly string[]> = [];
        const askQueue: Array<{
            readonly question: ToolQuestion;
            readonly answer: (label: string) => void;
        }> = [];
        let wakeup = deferred<void>();
        const canAsk = promptUnavailable(config, state) === null;

        const toolCtx: ToolContext = {
            cwd: state.projectRoot,
            signal,
            sessionId: state.sessionId,
            projectId: state.projectId,
            turnIndex: state.globalTurnIndex,
            turnState,
            history: state.history,
            provider,
            config,
            activeModel,
            headless: state.headless,
            log: () => {},
            emitProgress: (lines) => {
                progressQueue.push(lines);
                wakeup.resolve();
            },
            ...(canAsk
                ? {
                      ask: (question: ToolQuestion) =>
                          new Promise<string>((answer) => {
                              askQueue.push({ question, answer });
                              wakeup.resolve();
                          }),
                  }
                : {}),
            ...(subagentContext ? { subagentContext } : {}),
        };

        const execPromise = tool.execute(call.args, toolCtx);
        let executed = false;
        let hadError = false;
        let toolError: unknown = null;
        let toolResultRaw: ToolResult | null = null;
        execPromise.then(
            (r) => {
                toolResultRaw = r;
                executed = true;
                wakeup.resolve();
            },
            (e) => {
                toolError = e;
                hadError = true;
                executed = true;
                wakeup.resolve();
            },
        );

        while (true) {
            await wakeup.promise;
            wakeup = deferred<void>();
            while (progressQueue.length > 0) {
                const lines = progressQueue.shift()!;
                const progressEvent: Event = {
                    type: "tool.progress",
                    id: call.id,
                    lines,
                };
                yield progressEvent;
                // Volatile UI state — not persisted to the session transcript.
            }
            while (askQueue.length > 0) {
                const { question, answer } = askQueue.shift()!;
                const qEvent: Event = {
                    type: "userQuestion.prompt",
                    id: call.id,
                    payload: {
                        question: question.question,
                        options: question.options,
                        multiSelect: false,
                    },
                    respond: answer,
                };
                yield qEvent;
                await session.appendEvent(transcriptable(qEvent));
            }
            if (executed) break;
        }

        const result = hadError
            ? thrownResult(toolError)
            : (toolResultRaw as unknown as ToolResult);

        // AskUserQuestion: surface the question to the UI, replace the tool's
        // payload-shaped result with the user's answer string before pushing it
        // into history. The model only sees the answer. A call carrying several
        // questions is put to the user one at a time — the prompt UI holds one
        // question, and each answer is labelled so the model can tell them apart.
        let finalResult: ToolResult = result;
        if (result.ok && isUserQuestion(result.value) && state.parentSessionId !== undefined) {
            // A fork carries the parent's tools, AskUserQuestion included, and
            // nothing answers a subagent's prompt: it would wait forever.
            finalResult = {
                ok: false,
                error: "No one can answer a question inside a subagent. Decide for yourself, and say in your final message what you assumed.",
            };
        } else if (result.ok && isUserQuestion(result.value)) {
            const questions = result.value.questions;
            const answers: string[] = [];
            for (const q of questions) {
                const d = deferred<string>();
                const qEvent: Event = {
                    type: "userQuestion.prompt",
                    id: call.id,
                    payload: {
                        question: q.question,
                        options: q.options,
                        multiSelect: q.multiSelect,
                    },
                    respond: (answer) => d.resolve(answer),
                };
                yield qEvent;
                await session.appendEvent(transcriptable(qEvent));
                answers.push(await d.promise);
            }
            const value =
                questions.length === 1
                    ? (answers[0] ?? "")
                    : questions.map((q, i) => `${q.question}: ${answers[i] ?? ""}`).join("\n");
            finalResult = { ok: true, value };
        }

        const endEvent: Event = {
            type: "tool.end",
            id: call.id,
            name: call.name,
            result: finalResult,
        };
        yield endEvent;
        await session.appendEvent(transcriptable(endEvent));

        // PostToolUse hook: fire-and-forget after successful tool call.
        // Extract file paths from args for tools that carry a `path` field.
        if (finalResult.ok) {
            const args = call.args as Record<string, unknown> | undefined;
            const filePaths: string[] = [];
            if (args && typeof args["path"] === "string") filePaths.push(args["path"]);
            void runEventHooks(
                config.hooks,
                "PostToolUse",
                {
                    tool_name: call.name,
                    tool_args: call.args,
                    ...(filePaths.length > 0 ? { file_paths: filePaths } : {}),
                    project_dir: state.projectRoot,
                    model: activeModel,
                    context_window: state.contextWindow,
                },
                signal,
            );
        }
        state.history.push(toolResultMessage(call.id, finalResult));

        // ExitPlanMode / EnterPlanMode special-case: result shape signals a mode-flip prompt.
        if (result.ok && isRequestModeFlip(result.value)) {
            const target =
                result.value.target === "PLAN"
                    ? "PLAN"
                    : planExitMode(config.permissions?.defaultMode);
            // No-op when already in the target mode: skip the prompt entirely.
            if (state.mode === target) {
                if (state.mode === "PLAN") resetDenialTrail(state);
                continue;
            }
            const d = deferred<PromptResponse>();
            const reason: PromptReason = target === "PLAN" ? "enter_plan_mode" : "exit_plan_mode";
            const flipPayload: PermissionPromptPayload = {
                reason,
                toolCall,
                target,
                ...(result.value.planPath ? { planPath: result.value.planPath } : {}),
            };
            const flipEvent: Event = {
                type: "permission.prompt",
                payload: flipPayload,
                respond: (r) => d.resolve(r),
            };
            yield flipEvent;
            await session.appendEvent(transcriptable(flipEvent));
            const response = await d.promise;
            if (response === "allow_once" || response === "allow_session") {
                state.mode = target;
                resetDenialTrail(state);
                // The tool result the model reads back is the bare
                // `{"kind":"request_mode_flip",...}` payload — it says a prompt
                // was *requested*, never that the user answered it. Without
                // this flag the model's next turn has no way to know the plan
                // was approved, and it asks "shall I start?". turn.ts turns the
                // flag into an explicit go-ahead before the next model call.
                if (target !== "PLAN") state.planJustAccepted = true;
                const modeEvent: Event = { type: "mode.changed", mode: state.mode };
                yield modeEvent;
                await session.appendEvent(transcriptable(modeEvent));
            }
        }

        // PLAN-mode loop guard: only PLAN-driven denials count, which were
        // already handled in the deny branch above. Successful tool runs reset.
        if (state.mode === "PLAN") resetDenialTrail(state);
    }
}
