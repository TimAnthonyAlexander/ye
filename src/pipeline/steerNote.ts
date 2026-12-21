import type { MailboxSender } from "../subagents/mailbox.ts";
import { systemNote } from "./systemNote.ts";

const senderName = (senders: readonly MailboxSender[]): string => {
    const unique = [...new Set(senders)];
    if (unique.length > 1) return "the user and the parent agent";
    return unique[0] === "user" ? "the user" : "the parent agent";
};

// A subagent read a message as its new task: a remark from the user paused its
// work, and replying ended its turn, which for a subagent ends the whole task.
export const steerNote = (senders: readonly MailboxSender[]): string =>
    systemNote(
        `The message${senders.length > 1 ? "s" : ""} above from ${senderName(senders)} came in while you are working on your task. ` +
            "It does not replace your task: take it into account, answer in a sentence if it asks something, and carry on with the task. " +
            "Change course or stop only if the message plainly tells you to; never pause, stop or undo things in reaction to a remark. " +
            "Ending your turn ends your whole task and hands in your report, so don't end it just to reply.",
    );

export const resumeNote = (from: MailboxSender): string =>
    systemNote(
        `The message above from ${senderName([from])} resumes you after you finished. ` +
            "Your earlier task still stands unless the message changes it; if you had not finished it, continue it. " +
            "Ending your turn ends your task again and hands in your report.",
    );
