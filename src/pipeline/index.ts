import { FALLBACK_CONTEXT_WINDOW, type Config } from "../config/index.ts";
import type { ImageRef } from "../images/types.ts";
import type { Message, Provider } from "../providers/index.ts";
import { openSession, type SessionHandle } from "../storage/index.ts";
import type { MailboxDrain } from "../subagents/mailbox.ts";
import type { Event, StopReason } from "./events.ts";
import { dropGhostWaitNudge } from "./ghostWait.ts";
import { addNote } from "./notes.ts";
import { newShapingFlags, newTurnState, type SessionState } from "./state.ts";
import { runTurn } from "./turn.ts";
import { steerNote } from "./steerNote.ts";
import { stripNotes, systemNote } from "./systemNote.ts";
import { ULTRATHINK_NOTE } from "./ultrathink.ts";

const FINAL_TURN_NOTE = systemNote(
    "This is your last turn: your turn budget is used up after this reply. Do not call any more tools. Write your final report now from what you have found so far, and say plainly what you did not get to. This reply is the only thing the parent agent receives.",
);

export type { Event, StopReason } from "./events.ts";
export { newShapingFlags, newTurnState, resetShapingFlags } from "./state.ts";
export type { SessionState } from "./state.ts";

export interface CreateSessionInput {
    readonly provider: Provider;
    readonly config: Config;
    readonly projectId: string;
    readonly projectRoot: string;
    readonly modeOverride?: string;
}

// Build session state once per Ink session. Caller passes it back into queryLoop
// for each user prompt. Mode mutates here; callers (UI keybinds) treat it as the
// single source of truth for current mode.
export const createSessionState = async (
    input: CreateSessionInput,
): Promise<{ state: SessionState; session: SessionHandle }> => {
    const session = await openSession(input.projectId);
    let contextWindow = FALLBACK_CONTEXT_WINDOW;
    try {
        contextWindow = await input.provider.getContextSize(input.config.defaultModel.model);
    } catch {
        // keep fallback
    }
    const state: SessionState = {
        sessionId: session.sessionId,
        projectId: input.projectId,
        projectRoot: input.projectRoot,
        mode:
            (input.modeOverride as SessionState["mode"]) ??
            input.config.permissions?.defaultMode ??
            "AUTO",
        contextWindow,
        history: [],
        sessionRules: [],
        denialTrail: null,
        compactedThisTurn: false,
        headless: false,
        shapingFlags: newShapingFlags(),
        globalTurnIndex: 0,
        selectedMemory: null,
        turnState: newTurnState(),
        ghostWaitFiredThisPrompt: false,
        ghostWaitSuppressNext: false,
        ...(input.config.outputStyle !== undefined
            ? { outputStyle: input.config.outputStyle }
            : {}),
    };
    return { state, session };
};

export interface QueryLoopInput {
    readonly provider: Provider;
    readonly config: Config;
    readonly state: SessionState;
    readonly session: SessionHandle;
    readonly userPrompt: string;
    // Images pasted into the prompt, already stored (see images/prepare.ts).
    readonly images?: readonly ImageRef[];
    readonly signal?: AbortSignal;
    // Override the per-loop turn budget (subagents pass their own narrower limit).
    readonly maxTurnsOverride?: number;
    // Messages the user typed while the chain runs, for a subagent or the main
    // chain. Drained at a turn boundary only — never mid-turn, which would
    // splice a user message between an assistant tool call and its result.
    readonly mailbox?: MailboxDrain;
    // The user's own text asked for `ultrathink` (see ultrathink.ts). Decided by
    // the caller on the text as typed, before @-mentions and hook context are
    // appended, so a mentioned file that names the keyword does not count.
    readonly ultrathink?: boolean;
}

// The main chain runs until the work is done, as Claude Code's does: a default
// ceiling of 100 calls stopped long builds mid-edit after ~17 minutes with no
// word of why. `maxTurns.master` set above 0 still caps it; the spend cap is
// `budget.maxUsd`.
export const mainChainTurnCap = (config: Config): number => {
    const master = config.maxTurns?.master ?? 0;
    return master > 0 ? master : Infinity;
};

// Drives turns until a terminal stop reason fires. Yields all turn events
// to the caller.
export async function* queryLoop(input: QueryLoopInput): AsyncGenerator<Event> {
    const images = input.images && input.images.length > 0 ? { images: input.images } : {};
    const userMessage: Message = { role: "user", content: input.userPrompt, ...images };
    input.state.history.push(userMessage);
    input.state.promptEffort = input.ultrathink === true ? "xhigh" : undefined;
    input.state.ghostWaitFiredThisPrompt = false;
    input.state.ghostWaitSuppressNext = false;
    // A goal the idle guard paused is checked again from the next prompt on.
    if (input.state.goal !== undefined) {
        input.state.goal.paused = false;
        input.state.goal.idleChecks = 0;
    }
    // The first runTurn inside this prompt will bump globalTurnIndex by 1.
    // Recording it now lets /rewind map "user message N" → "first turn that
    // ran for it = checkpoint to revert against".
    const firstTurnGlobalIdx = input.state.globalTurnIndex + 1;
    await input.session.appendEvent({
        type: "user.message",
        content: input.userPrompt,
        mode: input.state.mode,
        ...images,
    });
    await input.session.appendEvent({
        type: "prompt.start",
        firstTurnGlobalIdx,
        preview: input.userPrompt.slice(0, 80),
    });
    if (input.ultrathink === true) await addNote(input.state, input.session, ULTRATHINK_NOTE);

    const maxTurns = input.maxTurnsOverride ?? mainChainTurnCap(input.config);
    const signal = input.signal ?? new AbortController().signal;

    // Read/Edit/Write hash tracking and TodoWrite list live on SessionState
    // so they persist across user prompts within a single session — the
    // typical "Read README, then user follows up with 'Edit README'" pattern
    // shouldn't re-Read. Edit/Write re-hash the file before writing to catch
    // any external drift, so persistence is safe.
    const turnState = input.state.turnState;

    let turnIndex = 0;
    while (turnIndex < maxTurns) {
        // Drained here, at the top, rather than after the turn that observed it:
        // a message pushed into history is only "delivered" once a turn actually
        // reads it, and only this position guarantees one follows.
        const steers = input.mailbox?.drain() ?? [];
        for (const steer of steers) {
            const steerImages =
                steer.images && steer.images.length > 0 ? { images: steer.images } : {};
            input.state.history.push({ role: "user", content: steer.text, ...steerImages });
            await input.session.appendEvent({
                type: "user.message",
                content: steer.text,
                mode: input.state.mode,
                ...steerImages,
            });
            // A rewind point of its own, like a prompt that started a chain.
            await input.session.appendEvent({
                type: "prompt.start",
                firstTurnGlobalIdx: input.state.globalTurnIndex + 1,
                preview: steer.text.slice(0, 80),
            });
        }
        // The main chat's typed messages come through a mailbox too; only a
        // subagent reads one as a remark beside its task.
        if (steers.length > 0 && input.state.parentSessionId !== undefined) {
            await addNote(input.state, input.session, steerNote(steers.map((s) => s.from)));
        }

        // A subagent that hits its ceiling mid-investigation would otherwise hand
        // back whatever it last said, often a "Let me check X" with no report.
        if (
            input.state.parentSessionId !== undefined &&
            maxTurns > 1 &&
            turnIndex === maxTurns - 1
        ) {
            await addNote(input.state, input.session, FINAL_TURN_NOTE);
        }

        // A wakeup starts a chain with a note as its prompt: nothing typed.
        const userText = [
            ...(turnIndex === 0 ? [input.userPrompt] : []),
            ...steers.map((s) => s.text),
        ]
            .map(stripNotes)
            .filter((text) => text.length > 0)
            .join("\n\n");

        const turn = runTurn({
            provider: input.provider,
            config: input.config,
            session: input.session,
            state: input.state,
            turnState,
            turnIndex,
            maxTurns,
            signal,
            ...(userText.length > 0 ? { userText } : {}),
        });

        // A turn that read a message the user sent answers that message, not
        // the nudge, so it is never held back as a trivial ack.
        const suppress = input.state.ghostWaitSuppressNext && steers.length === 0;
        input.state.ghostWaitSuppressNext = false;

        const buf: Event[] = [];
        // The reply to a ghost-wait nudge is held back, not discarded: a tool
        // call proves the turn is real work, and from that moment everything
        // held — the text before the call, the call, and the rest of the turn —
        // has to reach the UI live. Holding past the first tool call would also
        // deadlock outright, since permission.prompt carries the callback the
        // turn is blocked on.
        let holding = suppress;
        let stopReason: StopReason | undefined;
        while (true) {
            const next = await turn.next();
            if (next.done) {
                stopReason = next.value;
                break;
            }
            if (!holding) {
                yield next.value;
                continue;
            }
            buf.push(next.value);
            if (
                next.value.type === "model.toolCall" ||
                next.value.type === "model.toolCall.starting"
            ) {
                holding = false;
                for (const event of buf) yield event;
                buf.length = 0;
            }
        }

        if (holding) {
            const last = input.state.history[input.state.history.length - 1];
            const isTrivial =
                stopReason === "end_turn" &&
                last?.role === "assistant" &&
                !last.tool_calls?.length &&
                typeof last.content === "string";
            if (isTrivial) {
                input.state.history.pop();
                dropGhostWaitNudge(input.state.history);
            } else {
                for (const event of buf) yield event;
            }
        }

        // A turn aborted mid-tool still ends "continue". Going round would drain
        // the mailbox into a chain that is already cancelled, swallowing the
        // message the user queued before pressing Ctrl+C.
        if (signal.aborted) break;
        if (stopReason !== "continue") {
            // A steer that landed while the chain was ending revives it, but the
            // turn ceiling still wins — it is the one budget nothing may raise.
            if (input.mailbox?.hasQueued() === true && turnIndex + 1 < maxTurns) {
                turnIndex += 1;
                continue;
            }
            break;
        }
        turnIndex += 1;
    }

    if (!signal.aborted) {
        input.mailbox?.rejectQueued(
            `not delivered — the subagent stopped at its ceiling of ${maxTurns} turns`,
        );
    }
}
