import type { Message } from "../types.ts";

// dario scrubs a list of "orchestration tags" out of requests —
// `<system-reminder>` among them (ORCHESTRATION_TAG_NAMES in its proxy.js) —
// and Ye's history is full of them: git status, background task and monitor
// notices, verify failures, lazily-loaded subdirectory notes, the plan and
// ghost-wait nudges. Against dario 5.5.32 none of it reached the model, and a
// message that was *only* a reminder reached Anthropic as an empty text block
// still carrying Ye's cache breakpoint — a non-retryable 400 that killed the
// turn.
//
// Neither is true of a current dario. Since 5.5.80 `sanitizeMessages` returns
// before scrubbing anything for a request `isGenuineCCClient` accepts, which
// every Ye request is (./passthrough.ts), and the empty-block breakpoint bug
// was fixed upstream (dario#1117). Ye itself now writes every note as
// `<system-note>` (pipeline/systemNote.ts), but a resumed session recorded
// before that still carries `<system-reminder>` in its history, so the rename
// stays as a safety net for those: it keeps them alive if a request ever misses
// the passthrough shape or meets an older proxy the user runs themselves —
// dario's own `--preserve-orchestration-tags` opt-out is a daemon flag Ye
// cannot rely on.
const OPEN = /<system-reminder>/g;
const CLOSE = /<\/system-reminder>/g;

export const DARIO_REMINDER_TAG = "system-note";

export const rewriteReminderTags = (text: string): string =>
    text.includes("<system-reminder>") || text.includes("</system-reminder>")
        ? text.replace(OPEN, `<${DARIO_REMINDER_TAG}>`).replace(CLOSE, `</${DARIO_REMINDER_TAG}>`)
        : text;

export const rewriteReminders = (messages: readonly Message[]): readonly Message[] => {
    let changed = false;
    const out = messages.map((m) => {
        // A tool result is a file, a grep hit or command output: rewriting a tag
        // in it showed the model text that is not on disk, and every Edit
        // quoting that text missed.
        if (m.role === "tool" || typeof m.content !== "string") return m;
        const rewritten = rewriteReminderTags(m.content);
        if (rewritten === m.content) return m;
        changed = true;
        return { ...m, content: rewritten };
    });
    return changed ? out : messages;
};
