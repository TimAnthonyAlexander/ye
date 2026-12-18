import { Box, Text, useInput, useStdout } from "ink";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { onWheel } from "../ui/screen.ts";
import { messageRows } from "./markdownBlocks.ts";
import {
    AT_BOTTOM,
    maxOffset,
    resolveOffset,
    type Scroll,
    transcriptWindow,
    unitHeight,
} from "./transcriptWindow.ts";
import type { ChatItem } from "./chatItems.ts";
import { ContextPanel } from "./contextPanel.tsx";
import { EDGE_MARGIN, LINE_INDENT, lineColumns } from "./panel.tsx";
import { AssistantLine, MessageView } from "./message.tsx";
import { Thinking } from "./thinking.tsx";
import { ThinkingDone, ThinkingLive } from "./thinkingBlock.tsx";
import { currentEntry, liveRunLine, runFailures, runSummary } from "./runSummary.ts";
import { clipLine, RunningLead, ToolCallView, type ToolCallEntry } from "./toolCall.tsx";
import { cellWidth, cutEnd } from "../ui/textWidth.ts";
import { formatThought } from "./toolSummary.ts";
import { blankBefore, endsWithBlank, groupItems, type RenderUnit } from "./transcriptLayout.ts";
import { columnsOf } from "../ui/tty.ts";

export { itemKey } from "./transcriptLayout.ts";
export { type ChatItem, newChatItemId } from "./chatItems.ts";

interface ChatProps {
    readonly items: readonly ChatItem[];
    readonly streamingText: string;
    readonly streaming: boolean;
    // Toggled with Ctrl+O: expands runs into their calls and shows full tool results.
    readonly verbose: boolean;
    // Changed by App when the view should return to the newest output: a
    // prompt sent, another conversation opened, a session switched.
    readonly jumpToken: number;
    // The terminal's width and the rows the pane got, as props so a resize or
    // a taller input re-renders this memoized view.
    readonly columns: number;
    readonly paneRows: number;
}

interface RenderItemProps {
    readonly item: ChatItem;
    readonly verbose: boolean;
    readonly thoughtMs?: number;
}

// Memoized: re-renders only when the item reference changes. Tool calls get
// new entry references on status updates (entry: {...prev, status}), which
// is what we want; messages and system items never mutate after creation.
export const RenderItem = memo(({ item, verbose, thoughtMs }: RenderItemProps) => {
    if (item.kind === "message") {
        if (item.role === "assistant") {
            return <AssistantLine content={item.content} footer={item.footer} />;
        }
        return (
            <MessageView message={{ role: item.role, content: item.content }} mode={item.mode} />
        );
    }
    if (item.kind === "system") {
        return (
            <Box marginBottom={1}>
                <Text dimColor>{item.content}</Text>
            </Box>
        );
    }
    if (item.kind === "thinking") {
        if (item.status === "live") {
            return (
                <ThinkingLive content={item.content} startedAt={item.startedAt} verbose={verbose} />
            );
        }
        return (
            <ThinkingDone
                elapsedMs={item.elapsedMs ?? 0}
                content={item.content}
                verbose={verbose}
            />
        );
    }
    if (item.kind === "context") {
        return <ContextPanel snapshot={item.snapshot} />;
    }
    return (
        <ToolCallView
            entry={item.entry}
            verbose={verbose}
            {...(thoughtMs !== undefined ? { thoughtMs } : {})}
        />
    );
});
RenderItem.displayName = "RenderItem";

interface RunViewProps {
    readonly entries: readonly ToolCallEntry[];
    readonly thoughtMs: number;
}

const RUN_HINT = " · ctrl+o";

// A run in progress shows the call being made, live; once nothing in it is
// running it is the summary.
const RunView = memo(({ entries, thoughtMs }: RunViewProps) => {
    const { stdout } = useStdout();
    const cols = lineColumns(columnsOf(stdout));
    const current = currentEntry(entries);
    if (current.status === "running") {
        const progress = current.progress ?? [];
        return (
            <Box flexDirection="column">
                <Box>
                    <RunningLead key={current.id}>
                        {(leadWidth) => {
                            const line = liveRunLine(entries, cols, leadWidth);
                            return (
                                <>
                                    <Text>{line.phrase}</Text>
                                    {line.tail.length > 0 && <Text dimColor> · {line.tail}</Text>}
                                </>
                            );
                        }}
                    </RunningLead>
                </Box>
                {progress.length > 0 && (
                    <Box flexDirection="column" paddingLeft={2}>
                        {progress.map((l, i) => (
                            <Text key={`p-${i}`} dimColor>
                                ↳ {clipLine(l)}
                            </Text>
                        ))}
                    </Box>
                )}
            </Box>
        );
    }
    const thought = formatThought(thoughtMs);
    const failures = runFailures(entries);
    const tail = `${failures.length > 0 ? ` · ${failures}` : ""}${thought !== null ? ` · ${thought}` : ""}${RUN_HINT}`;
    const summary = cutEnd(runSummary(entries), Math.max(1, cols - 2 - cellWidth(tail)));
    return (
        <Box>
            <Text dimColor>
                {"+ "}
                {summary}
                {tail}
            </Text>
        </Box>
    );
});
RunView.displayName = "RunView";

interface RenderUnitProps {
    readonly unit: RenderUnit;
    readonly prev: RenderUnit | undefined;
    readonly expanded: boolean;
}

const LINE_LEFT = EDGE_MARGIN + LINE_INDENT;

// A sent message is a panel, which keeps its own edge margins.
const isPanel = (unit: RenderUnit): boolean =>
    unit.kind === "single" && unit.item.kind === "message" && unit.item.role === "user";

const RenderUnitView = ({ unit, prev, expanded }: RenderUnitProps) => (
    <Box
        flexDirection="column"
        marginTop={blankBefore(prev, unit, expanded) ? 1 : 0}
        paddingLeft={isPanel(unit) ? 0 : LINE_LEFT}
        paddingRight={isPanel(unit) ? 0 : EDGE_MARGIN}
    >
        {unit.kind === "single" ? (
            <RenderItem
                item={unit.item}
                verbose={expanded}
                {...(unit.thoughtMs !== undefined ? { thoughtMs: unit.thoughtMs } : {})}
            />
        ) : (
            <RunView entries={unit.entries} thoughtMs={unit.thoughtMs} />
        )}
    </Box>
);

// The current step's state lives at the end of the transcript; scanning back to
// the last message is enough, and keeps a call abandoned long ago from
// silencing the spinner.
const tailState = (items: readonly ChatItem[]) => {
    let runningTool = false;
    let liveThinking = false;
    for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i]!;
        if (item.kind === "message") break;
        if (item.kind === "toolCall" && item.entry.status === "running") runningTool = true;
        if (item.kind === "thinking" && item.status === "live") liveThinking = true;
    }
    return { runningTool, liveThinking };
};

const WHEEL_ROWS = 3;

const ChatInner = ({
    items,
    streamingText,
    streaming,
    verbose,
    jumpToken,
    columns: cols,
    paneRows,
}: ChatProps) => {
    // A keystroke re-renders App but leaves `items` referentially identical, so
    // the grouping is memoized on it rather than redone per character.
    const units = useMemo(() => groupItems(items, verbose), [items, verbose]);
    const { runningTool, liveThinking } = useMemo(() => tailState(items), [items]);

    // While a tool is mid-execution, its own running indicator signals
    // liveness — the generic Thinking spinner would compete with it.
    const lastUnit = units[units.length - 1];
    const showStreamingText = streaming && !runningTool && streamingText.length > 0;
    const showThinking = streaming && !runningTool && !showStreamingText && !liveThinking;
    const afterTool = lastUnit !== undefined && !endsWithBlank(lastUnit);
    const tailRows = showStreamingText
        ? messageRows(streamingText, lineColumns(cols)) + 1 + (afterTool ? 1 : 0)
        : showThinking
          ? 2 + (afterTool ? 1 : 0)
          : afterTool
            ? 1
            : 0;

    const unitRows = useMemo(
        () => units.map((unit, i) => unitHeight(unit, units[i - 1], cols, verbose)),
        [units, cols, verbose],
    );
    const heights = [...unitRows, tailRows];
    const total = heights.reduce((sum, h) => sum + h, 0);

    const [scroll, setScroll] = useState<Scroll>(AT_BOTTOM);
    const offset = resolveOffset(scroll, total, paneRows);
    const live = useRef({ offset, total, paneRows });
    live.current = { offset, total, paneRows };

    const scrollBy = (rows: number): void => {
        const now = live.current;
        const next = Math.min(maxOffset(now.total, now.paneRows), Math.max(0, now.offset + rows));
        setScroll(next === 0 ? AT_BOTTOM : { offset: next, total: now.total });
    };

    // A transcript that shrank (a think folded, the spinner gone) clamps the
    // offset; store the clamped one, or the old anchor would scroll the view
    // up again on its own once the transcript grows back past it.
    useEffect(() => {
        if (scroll.offset === 0) return;
        if (offset === 0) setScroll(AT_BOTTOM);
        else if (offset !== scroll.offset + total - scroll.total) setScroll({ offset, total });
    });
    useEffect(() => setScroll(AT_BOTTOM), [jumpToken]);
    useEffect(
        () => onWheel((direction) => scrollBy(direction === "up" ? WHEEL_ROWS : -WHEEL_ROWS)),
        [],
    );
    useInput((_input, key) => {
        const page = Math.max(1, live.current.paneRows - 2);
        if (key.pageUp) scrollBy(page);
        if (key.pageDown) scrollBy(-page);
    });

    const { start, end, shift } = transcriptWindow(heights, offset, paneRows);
    const visible = units.slice(start, Math.min(end, units.length));
    const showTail = end > units.length;

    return (
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
            <Box
                flexDirection="column"
                flexGrow={1}
                flexShrink={1}
                overflowY="hidden"
                // A conversation shorter than the pane reads from the top like a
                // page; once it overflows, the newest output stays at the bottom.
                justifyContent={total > paneRows ? "flex-end" : "flex-start"}
            >
                <Box flexDirection="column" flexShrink={0} marginBottom={-shift}>
                    {visible.map((unit, i) => (
                        <RenderUnitView
                            key={unit.key}
                            unit={unit}
                            prev={units[start + i - 1]}
                            expanded={verbose}
                        />
                    ))}
                    {showTail &&
                        (showStreamingText ? (
                            <Box
                                marginTop={afterTool ? 1 : 0}
                                paddingLeft={LINE_LEFT}
                                paddingRight={EDGE_MARGIN}
                            >
                                <AssistantLine content={streamingText} />
                            </Box>
                        ) : showThinking ? (
                            <Box
                                marginTop={afterTool ? 1 : 0}
                                paddingLeft={LINE_LEFT}
                                paddingRight={EDGE_MARGIN}
                            >
                                <Thinking />
                            </Box>
                        ) : (
                            afterTool && <Text> </Text>
                        ))}
                </Box>
            </Box>
            {offset > 0 && (
                <Text dimColor>
                    {" ".repeat(LINE_LEFT)}↓ {offset} more row{offset === 1 ? "" : "s"} below · PgDn
                    or scroll down
                </Text>
            )}
        </Box>
    );
};

// Wrapped so a keystroke that only changes App's input buffer — leaving Chat's
// props referentially unchanged — skips this subtree entirely instead of
// re-running the grouping and reconciling the whole transcript.
export const Chat = memo(ChatInner);
Chat.displayName = "Chat";
