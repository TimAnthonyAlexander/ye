import { Box, Text, useInput, useStdout } from "ink";
import { useState } from "react";
import type { MailboxMessage } from "../subagents/mailbox.ts";
import { RenderUnitView, type ChatItem } from "./chat.tsx";
import { messageRows } from "./markdownBlocks.ts";
import { expandedTextLines } from "./toolResult.ts";
import { toolCallRows } from "./toolCall.tsx";
import { blankBefore, groupItems, type RenderUnit } from "./transcriptLayout.ts";
import { cellWidth } from "../ui/textWidth.ts";
import { theme } from "../ui/theme.ts";

interface SubagentTranscriptProps {
    readonly title: string;
    readonly status: string;
    readonly items: readonly ChatItem[];
    readonly queued: readonly MailboxMessage[];
    readonly rejected: readonly MailboxMessage[];
    // Returns "" when the message was queued, otherwise the reason it was not.
    readonly onSend: (text: string) => string;
    // Rows the agent list below this view occupies, so the window this view
    // fills leaves room for it. The list is one row per agent plus its hint.
    readonly listRows: number;
    // Rows of the plan usage block App draws under the status bar.
    readonly planRows: number;
    // True while the list is asking whether to stop an agent. The confirm key
    // is a bare letter, so the composer has to stand down or it would swallow
    // the answer into the draft.
    readonly composerDisabled: boolean;
    readonly verbose: boolean;
}

// Rows reserved for the header, the truncation marker, the composer, the hint,
// and everything App draws below the transcript (cwd line, status bar) other
// than the agent list and the plan block, which are passed in.
const CHROME_ROWS = 12;

const THINKING_TAIL_ROWS = 5;

const unitRows = (unit: RenderUnit, cols: number, verbose: boolean): number => {
    if (unit.kind === "run") {
        const running = unit.entries.find((e) => e.status === "running");
        return 1 + (running?.progress?.length ?? 0);
    }
    const item = unit.item;
    switch (item.kind) {
        case "message":
            return messageRows(item.content, cols) + 1;
        case "system": {
            let lines = 0;
            for (const para of item.content.split("\n")) {
                lines += Math.max(1, Math.ceil(cellWidth(para) / Math.max(1, cols)));
            }
            return lines + 1;
        }
        case "toolCall":
            return toolCallRows(item.entry, cols, verbose);
        case "thinking":
            if (item.status === "live") {
                const tail = item.content.split("\n").filter((l) => l.trim().length > 0);
                return 1 + Math.min(THINKING_TAIL_ROWS, tail.length);
            }
            return 1 + (verbose ? expandedTextLines(item.content).length : 0);
        default:
            return 2;
    }
};

// Rows a unit takes as RenderUnitView draws it, including the blank line
// above it. An estimate only where text wraps at word boundaries.
export const estimateUnitHeight = (
    unit: RenderUnit,
    prev: RenderUnit | undefined,
    cols: number,
    verbose: boolean,
): number => unitRows(unit, cols, verbose) + (blankBefore(prev, unit) ? 1 : 0);

// Fills a line budget backwards from `offset` items above the newest one. Always
// yields at least one item so a single item taller than the viewport still shows.
export const windowFromBottom = (
    heights: readonly number[],
    offset: number,
    maxLines: number,
): { readonly start: number; readonly end: number } => {
    if (heights.length === 0) return { start: 0, end: 0 };
    const end = Math.max(1, heights.length - offset);
    let start = end;
    let used = 0;
    while (start > 0) {
        const height = heights[start - 1]!;
        if (start < end && used + height > maxLines) break;
        used += height;
        start -= 1;
    }
    return { start, end };
};

export const SubagentTranscript = ({
    title,
    status,
    items,
    queued,
    rejected,
    onSend,
    listRows,
    planRows,
    composerDisabled,
    verbose,
}: SubagentTranscriptProps) => {
    const { stdout } = useStdout();
    const cols = stdout?.columns ?? 80;
    const rows = stdout?.rows ?? 24;
    const [draft, setDraft] = useState("");
    const [notice, setNotice] = useState("");

    useInput((input, key) => {
        if (composerDisabled) return;
        // The arrows belong to the agent list below — they switch agents, the
        // same movement that opened this view. This transcript follows the
        // newest output and is never scrolled, so it has nothing to spend them
        // on. Escape is deliberately unbound: it reads as "stop this agent".
        if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow || key.escape) {
            return;
        }
        if (key.return) {
            if (draft.trim().length === 0) return;
            const error = onSend(draft);
            setNotice(error);
            if (error.length === 0) setDraft("");
            return;
        }
        if (key.backspace || key.delete) {
            setDraft((d) => d.slice(0, -1));
            return;
        }
        // Ctrl/Meta chords belong to App (Ctrl+C aborts, Ctrl+O toggles
        // verbose) and to the agent list (Ctrl+K stops the selected agent).
        if (key.ctrl || key.meta || key.tab || input.length === 0) return;
        setNotice("");
        setDraft((d) => d + input);
    });

    // Grouped the way the main chat is, so an explore agent's thirty Reads are
    // one line here too. Nothing here is committed to <Static>, so the whole
    // list is regrouped on every render.
    const units = groupItems(items, verbose);
    const heights = units.map((unit, i) => estimateUnitHeight(unit, units[i - 1], cols, verbose));
    // Always the newest output — the view follows the agent instead of being
    // scrolled, so offset is pinned at 0.
    const { start, end } = windowFromBottom(
        heights,
        0,
        Math.max(4, rows - CHROME_ROWS - listRows - planRows),
    );
    const visible = units.slice(start, end);

    return (
        <Box flexDirection="column">
            <Box>
                <Text bold>{title}</Text>
                <Text dimColor> · {status}</Text>
            </Box>
            {start > 0 && <Text dimColor>… {start} earlier off screen</Text>}
            {visible.length === 0 ? (
                <Text dimColor>(no output yet)</Text>
            ) : (
                visible.map((unit, i) => (
                    <RenderUnitView
                        key={unit.key}
                        unit={unit}
                        prev={visible[i - 1]}
                        expanded={verbose}
                    />
                ))
            )}
            {rejected.length > 0 && (
                <Box flexDirection="column">
                    {rejected.map((message) => (
                        <Text key={message.id} color={theme.danger}>
                            ↳ {message.text} — {message.rejection}
                        </Text>
                    ))}
                </Box>
            )}
            {queued.length > 0 && (
                <Box flexDirection="column">
                    {queued.map((message) => (
                        <Text key={message.id} color={theme.accent}>
                            <Text dimColor>↳ queued </Text>
                            {message.text}
                        </Text>
                    ))}
                    <Text dimColor>delivered at the next turn boundary</Text>
                </Box>
            )}
            {notice.length > 0 && <Text color={theme.danger}>{notice}</Text>}
            <Box>
                <Text color={theme.accent}>{"› "}</Text>
                {draft.length > 0 ? <Text>{draft}</Text> : <Text dimColor>steer this agent…</Text>}
            </Box>
            <Text dimColor>type to steer · enter send · ↑↓ switch agent</Text>
        </Box>
    );
};
