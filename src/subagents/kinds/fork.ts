import { systemNote } from "../../pipeline/systemNote.ts";

// A fork runs on the parent's own system prompt, tools and model, so the only
// thing that tells it it is a fork is this message, after the inherited
// conversation.
export const forkTaskMessage = (prompt: string): string =>
    [
        systemNote(
            [
                "You are now a fork of the conversation above: a background copy of " +
                    "the agent that wrote it. Everything before this message is inherited context " +
                    "from the parent agent, not work you did. The parent keeps running and does not " +
                    "see anything you do.",
                "",
                "Rules for this fork: do only the task below, not the parent's other work. You run " +
                    "in AUTO permission mode. You cannot start subagents, message them, schedule " +
                    "wakeups or ask the user questions — those tools refuse inside a fork. When you " +
                    "are done, write one final message that stands on its own: the parent receives " +
                    "that message and nothing else, so restate any fact it needs instead of pointing " +
                    "at the conversation above.",
            ].join("\n"),
        ).trimStart(),
        "",
        "Your task:",
        prompt,
    ].join("\n");
