import { Box, Text, useStdout } from "ink";
import { type ReactNode, useMemo, useState } from "react";
import type { ToolRefusal } from "../pipeline/events.ts";
import type { ToolResult } from "../tools/index.ts";
import { frameAt, useAnimationTime } from "../ui/clock.ts";
import { cellWidth, cutEnd, takeCells } from "../ui/textWidth.ts";
import { colorDepth, theme } from "../ui/theme.ts";
import { columnsOf } from "../ui/tty.ts";
import { diffRows, hiddenRowsLabel } from "./diffRows.ts";
import { computeEditDiff, type EditDiff } from "./editDiff.ts";
import { lineColumns } from "./panel.tsx";
import { FRAME_MS, FRAMES } from "./spinner.ts";
import {
    expandedResultLines,
    shellOutputLines,
    VERBOSE_MAX_CHARS,
    VERBOSE_MAX_LINES,
} from "./toolResult.ts";
import {
    collapsedErrorLine,
    diffStatText,
    diffStatWidth,
    displayToolName,
    editReplacements,
    failureView,
    fitArgument,
    formatThought,
    middleCut,
    resultSize,
    summarizeArgs,
    writeDiffStat,
    type DiffStat,
} from "./toolSummary.ts";

export type ToolCallStatus = "running" | "done" | "error";

export interface ToolCallEntry {
    readonly id: string;
    readonly name: string;
    readonly args: unknown;
    readonly status: ToolCallStatus;
    readonly result?: ToolResult;
    // Set when the call was refused before it ran; see ToolRefusal.
    readonly refusal?: ToolRefusal;
    // The user was asked to allow this call.
    readonly prompted?: boolean;
    readonly progress?: readonly string[];
    // A `!` command the user ran: its output is drawn whatever the verbosity.
    readonly showOutput?: boolean;
}

const shownResultLines = (entry: ToolCallEntry, verbose: boolean): readonly string[] =>
    entry.showOutput
        ? shellOutputLines(entry.result)
        : verbose
          ? expandedResultLines(entry.result)
          : [];

// Action-line answer (shown next to the tool name) for tools where the result
// is a short, human-meaningful string. Returns null if not applicable.
const actionLineAnswer = (
    name: string,
    args: unknown,
    result: ToolResult | undefined,
): string | null => {
    if (!result || !result.ok) return null;
    if (name !== "AskUserQuestion") return null;
    if (typeof result.value !== "string") return null;
    if (result.value.startsWith("User dismissed")) return "(dismissed — user typing reply)";
    const labels = (() => {
        if (typeof args !== "object" || args === null) return [] as string[];
        const raw = (args as { options?: unknown }).options;
        if (!Array.isArray(raw)) return [] as string[];
        return raw
            .map((o) => {
                if (typeof o === "string") return o;
                if (
                    typeof o === "object" &&
                    o !== null &&
                    typeof (o as { label?: unknown }).label === "string"
                ) {
                    return (o as { label: string }).label;
                }
                return null;
            })
            .filter((s): s is string => s !== null);
    })();
    const idx = labels.findIndex((label) => label === result.value);
    const truncated = cutEnd(result.value, 61);
    return idx >= 0 ? `[${idx + 1}] ${truncated}` : `(typed) ${truncated}`;
};

const MAX_PROGRESS_LINE_WIDTH = 120;

const editDiff = (args: unknown, verbose: boolean): EditDiff | null => {
    if (typeof args !== "object" || args === null) return null;
    const a = args as Record<string, unknown>;
    const oldStr = typeof a["old_string"] === "string" ? (a["old_string"] as string) : null;
    const newStr = typeof a["new_string"] === "string" ? (a["new_string"] as string) : null;
    if (oldStr === null || newStr === null) return null;
    return computeEditDiff(
        oldStr,
        newStr,
        verbose ? { maxLines: VERBOSE_MAX_LINES, maxChars: VERBOSE_MAX_CHARS } : {},
    );
};

export const clipLine = (line: string): string =>
    cellWidth(line) > MAX_PROGRESS_LINE_WIDTH
        ? takeCells(line, MAX_PROGRESS_LINE_WIDTH) + "…"
        : line;

const wrappedRows = (text: string, indent: number, cols: number): number =>
    Math.max(1, Math.ceil((indent + cellWidth(text)) / Math.max(1, cols)));

// How many rows ToolCallView draws for `entry` at `cols`, for the transcript
// window. Mirrors the render below row for row.
export const toolCallRows = (entry: ToolCallEntry, cols: number, verbose: boolean): number => {
    let rows = 1;
    if (entry.status === "running") {
        for (const line of entry.progress ?? [])
            rows += wrappedRows(`↳ ${clipLine(line)}`, 2, cols);
    }
    const failed = entry.result !== undefined && !entry.result.ok;
    const diff =
        verbose && entry.name === "Edit" && entry.status !== "error"
            ? editDiff(entry.args, verbose)
            : null;
    if (diff !== null && !failed) rows += diff.segments.length + (diff.hidden > 0 ? 1 : 0);
    if (!verbose && failed) rows += 1;
    for (const line of shownResultLines(entry, verbose)) rows += wrappedRows(line, 2, cols);
    return rows;
};

interface Glyph {
    readonly ch: string;
    readonly color: string | undefined;
}

const finalGlyph = (status: ToolCallStatus, refusal: ToolRefusal | undefined): Glyph | null => {
    switch (status) {
        case "running":
            return null;
        case "done":
            return { ch: "✓", color: theme.success };
        case "error": {
            const view = failureView(refusal);
            return { ch: view.glyph, color: theme[view.role] };
        }
    }
};

export const runningTimer = (elapsedMs: number): string | null => {
    const sec = Math.floor(elapsedMs / 1000);
    return sec > 0 ? `(${sec}s)` : null;
};

// The glyph and its space, then the timer and its space once it shows.
export const runningLeadWidth = (timer: string | null): number =>
    2 + (timer !== null ? cellWidth(timer) + 1 : 0);

// The running glyph and timer, followed by the rest of the line, which is
// handed the lead's actual width: the timer has no upper bound, so a fixed
// allowance either wastes columns or, past it, wraps the line.
export const RunningLead = ({
    children,
}: {
    readonly children: (leadWidth: number) => ReactNode;
}) => {
    const now = useAnimationTime();
    const [startedAt] = useState(() => Date.now());
    const elapsed = Math.max(0, now - startedAt);
    const timer = runningTimer(elapsed);
    return (
        <>
            <Text color={theme.warning}>{FRAMES[frameAt(elapsed, FRAME_MS, FRAMES.length)]} </Text>
            {timer !== null && <Text dimColor>{timer} </Text>}
            {children(runningLeadWidth(timer))}
        </>
    );
};

const DiffView = ({
    diff,
    width,
    verbose,
}: {
    diff: EditDiff;
    width: number;
    verbose: boolean;
}) => (
    <Box flexDirection="column">
        {diffRows(diff, width, colorDepth, theme).map((row, i) => (
            <Text key={i}>
                {row.map((run, j) => (
                    <Text
                        key={j}
                        {...(run.color ? { color: run.color } : {})}
                        {...(run.backgroundColor ? { backgroundColor: run.backgroundColor } : {})}
                        bold={run.bold === true}
                        dimColor={run.dim === true}
                    >
                        {run.text}
                    </Text>
                ))}
            </Text>
        ))}
        {diff.hidden > 0 && <Text dimColor>{hiddenRowsLabel(diff.hidden, verbose)}</Text>}
    </Box>
);

interface Props {
    readonly entry: ToolCallEntry;
    readonly verbose: boolean;
    // Thinking folded into this line by chat.tsx.
    readonly thoughtMs?: number;
}

export const ToolCallView = ({ entry, verbose, thoughtMs }: Props) => {
    const { stdout } = useStdout();
    const cols = lineColumns(columnsOf(stdout));
    const final = finalGlyph(entry.status, entry.refusal);
    const failed = entry.result !== undefined && !entry.result.ok;
    const diff = useMemo(
        () =>
            entry.name === "Edit" && entry.status !== "error"
                ? editDiff(entry.args, verbose)
                : null,
        [entry.name, entry.status, entry.args, verbose],
    );
    // The diff is of one occurrence; replace_all applied it to every one.
    const occurrences = editReplacements(entry.result);
    const stat: DiffStat | null =
        diff !== null
            ? { added: diff.added * occurrences, removed: diff.removed * occurrences }
            : entry.name === "Write"
              ? writeDiffStat(entry.result)
              : null;
    const statText = stat !== null ? diffStatText(stat) : null;
    const size = resultSize(entry.name, entry.args, entry.result);
    const thought = thoughtMs !== undefined ? formatThought(thoughtMs) : null;
    const answerLine = actionLineAnswer(entry.name, entry.args, entry.result);

    const tailWidth =
        (size !== null ? 3 + cellWidth(size.text) : 0) +
        (statText !== null ? diffStatWidth(statText) : 0) +
        (thought !== null ? 3 + cellWidth(thought) : 0) +
        (answerLine !== null ? 3 + cellWidth(answerLine) : 0);
    const fullArg = summarizeArgs(entry.name, entry.args);
    const shownName = displayToolName(entry.name);

    const errorText = failed && entry.result && !entry.result.ok ? entry.result.error : null;
    const errorColor = theme[failureView(entry.refusal).role];
    const resultLines = shownResultLines(entry, verbose);
    const showProgress =
        entry.status === "running" && entry.progress !== undefined && entry.progress.length > 0;
    const line = (leadWidth: number): ReactNode => {
        const arg = fitArgument(
            {
                name: shownName,
                arg: fullArg,
                middle: middleCut(entry.name),
                tailWidth,
                leadWidth,
            },
            cols,
        );
        return (
            <>
                <Text bold>{shownName}</Text>
                {arg.length > 0 && <Text dimColor> · {arg}</Text>}
                {size !== null &&
                    (size.tone === "danger" ? (
                        <Text color={theme.danger}> · {size.text}</Text>
                    ) : (
                        <Text dimColor> · {size.text}</Text>
                    ))}
                {statText !== null && diffStatWidth(statText) > 0 && (
                    <Text>
                        {"  "}
                        {statText.add !== null && <Text color={theme.success}>{statText.add}</Text>}
                        {statText.add !== null && statText.del !== null && " "}
                        {statText.del !== null && <Text color={theme.danger}>{statText.del}</Text>}
                    </Text>
                )}
                {thought !== null && <Text dimColor> · {thought}</Text>}
                {answerLine !== null && (
                    <Text>
                        {" "}
                        → <Text color={theme.accent}>{answerLine}</Text>
                    </Text>
                )}
            </>
        );
    };
    return (
        <Box flexDirection="column">
            <Box>
                {final ? (
                    <>
                        <Text color={final.color}>{final.ch} </Text>
                        {line(2)}
                    </>
                ) : (
                    <RunningLead>{line}</RunningLead>
                )}
            </Box>
            {showProgress && entry.progress && (
                <Box flexDirection="column" paddingLeft={2}>
                    {entry.progress.map((line, i) => (
                        <Text key={`p-${i}`} dimColor>
                            ↳ {clipLine(line)}
                        </Text>
                    ))}
                </Box>
            )}
            {verbose && diff !== null && !failed && (
                <DiffView diff={diff} width={cols} verbose={verbose} />
            )}
            {!verbose && errorText !== null && (
                <Box paddingLeft={2}>
                    <Text color={errorColor}>{collapsedErrorLine(errorText, cols - 2)}</Text>
                </Box>
            )}
            {resultLines.length > 0 && (
                <Box flexDirection="column" paddingLeft={2}>
                    {resultLines.map((line, i) => (
                        <Text key={`r-${i}`} dimColor>
                            {line}
                        </Text>
                    ))}
                </Box>
            )}
        </Box>
    );
};
