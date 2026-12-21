import type { CollectedToolCall } from "./dispatch.ts";
import { systemNote } from "./systemNote.ts";

// The reply text the user saw is already in history as the assistant message.
export interface StoppedTurn {
    // The end of the reasoning streamed before the stop.
    readonly reasoning: string;
    // A tool call still being written when the stop came.
    readonly writing?: string;
    // Calls written out in full that never ran.
    readonly unrun?: readonly CollectedToolCall[];
    // Calls that were running; any unfinished one was cut off.
    readonly running?: readonly CollectedToolCall[];
}

const REASONING_TAIL = 1200;
const ARGS_MAX = 300;

const tail = (text: string, max: number): string =>
    text.length > max ? `…${text.slice(-max)}` : text;

const describeCall = (call: CollectedToolCall): string => {
    const args = JSON.stringify(call.args ?? {});
    return `${call.name} ${args.length > ARGS_MAX ? `${args.slice(0, ARGS_MAX)}…` : args}`;
};

export const stoppedTurnNote = (stopped: StoppedTurn): string => {
    const parts = ["The user stopped your last turn on purpose, before it finished."];
    if (stopped.running && stopped.running.length > 0) {
        parts.push(
            `These tool calls were running; any that had not finished was cut off, so its result above may be partial or an error:\n${stopped.running.map(describeCall).join("\n")}`,
        );
    }
    if (stopped.unrun && stopped.unrun.length > 0) {
        parts.push(
            `These tool calls were written but never ran:\n${stopped.unrun.map(describeCall).join("\n")}`,
        );
    }
    if (stopped.writing !== undefined) {
        parts.push(`You were writing a call to ${stopped.writing}; it never ran.`);
    }
    const reasoning = stopped.reasoning.trim();
    if (reasoning.length > 0) {
        parts.push(
            `The end of your reasoning at that moment:\n«${tail(reasoning, REASONING_TAIL)}»`,
        );
    }
    if (parts.length === 1)
        parts.push("No tool call or reasoning of yours was under way at that moment.");
    parts.push(
        "Do not retry what you were doing, in this reply or later, unless the user asks for it. If their next message refers to what you were doing, this is what they mean.",
    );
    return systemNote(parts.join("\n\n"));
};
