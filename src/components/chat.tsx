import { Box, Static, Text, useStdout } from "ink";
import { memo, useMemo, useRef } from "react";
import type { ContextSnapshot } from "../context/snapshot.ts";
import { ChatBanner, type ChatHeaderInfo } from "./chatBanner.tsx";
import { ContextPanel } from "./contextPanel.tsx";
import { AssistantLine, MessageView } from "./message.tsx";
import { Thinking } from "./thinking.tsx";
import { ThinkingDone, ThinkingLive } from "./thinkingBlock.tsx";
import { currentEntry, liveRunLine, runSummary } from "./runSummary.ts";
import { clipLine, RunningLead, ToolCallView, type ToolCallEntry } from "./toolCall.tsx";
import { cutEnd } from "../ui/textWidth.ts";
import { formatThought } from "./toolSummary.ts";
import {
    blankBefore,
    endsWithBlank,
    extendCommitted,
    groupItems,
    NO_COMMITTED_UNITS,
    type CommittedUnits,
    type RenderUnit,
} from "./transcriptLayout.ts";
import { theme } from "../ui/theme.ts";

export { computeDynamicStart, itemKey } from "./transcriptLayout.ts";

export type ChatItem =
    | {
          readonly kind: "message";
          readonly id: string;
          readonly role: "user" | "assistant";
          readonly content: string;
          // A later paragraph of the assistant reply in the item before it.
          readonly continues?: true;
      }
    | { readonly kind: "system"; readonly id: string; readonly content: string }
    | { readonly kind: "toolCall"; readonly entry: ToolCallEntry }
    | {
          readonly kind: "thinking";
          readonly id: string;
          readonly content: string;
          readonly status: "live" | "done";
          readonly startedAt: number;
          readonly elapsedMs?: number;
      }
    | ({ readonly kind: "banner"; readonly id: string } & ChatHeaderInfo)
    | { readonly kind: "context"; readonly id: string; readonly snapshot: ContextSnapshot };

interface ChatProps {
    readonly items: readonly ChatItem[];
    readonly streamingText: string;
    // True once an earlier paragraph of the reply being streamed is in
    // scrollback, so the rest continues it without a second bullet.
    readonly streamingContinues: boolean;
    readonly streaming: boolean;
    // Index up to which `items` are eligible for Static (scrollback) commit.
    // Advanced by App as runs end; never shrunk except on rotateSession.
    // Holds back a run still in progress so later routine calls can join it.
    readonly committedCount: number;
    // Toggled with Ctrl+O: expands runs into their calls and shows full tool results.
    // App repaints scrollback when it flips, so committed items honour it too.
    readonly verbose: boolean;
}

// Sequence-based IDs for messages/system items. Module-level is fine because
// these are minted at creation time (in setItems handlers), never during a
// render — the previous bug was a counter that bumped every itemKey() call.
let idSeq = 0;
export const newChatItemId = (): string => `c${++idSeq}`;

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
        if (item.continues) return <AssistantLine content={item.content} continues />;
        return <MessageView message={{ role: item.role, content: item.content }} />;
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
            return <ThinkingLive content={item.content} startedAt={item.startedAt} />;
        }
        return (
            <ThinkingDone
                elapsedMs={item.elapsedMs ?? 0}
                content={item.content}
                verbose={verbose}
            />
        );
    }
    if (item.kind === "banner") {
        return (
            <ChatBanner
                version={item.version}
                providerId={item.providerId}
                model={item.model}
                cwd={item.cwd}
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
// running it is the summary. Only a run with nothing running can be committed
// (computeDynamicStart), so the summary is all scrollback ever holds.
const RunView = memo(({ entries, thoughtMs }: RunViewProps) => {
    const { stdout } = useStdout();
    const cols = stdout?.columns ?? 80;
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
    const tail = `${thought !== null ? ` · ${thought}` : ""}${RUN_HINT}`;
    const summary = cutEnd(runSummary(entries), Math.max(1, cols - 2 - tail.length));
    return (
        <Box>
            <Text color={theme.success}>✓ </Text>
            <Text dimColor>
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

export const RenderUnitView = ({ unit, prev, expanded }: RenderUnitProps) => (
    <Box flexDirection="column" marginTop={blankBefore(prev, unit) ? 1 : 0}>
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

const ChatInner = ({
    items,
    streamingText,
    streamingContinues,
    streaming,
    committedCount,
    verbose,
}: ChatProps) => {
    // Stable commit boundary: items[0..committedCount) are eligible for Ink's
    // <Static> (scrollback). Static is append-only — re-rendering a previously
    // rendered item is a no-op — so we hold the boundary back until the
    // run it belongs to ends. That lets consecutive routine calls keep
    // merging into one run as they arrive without breaking Static's invariant.
    //
    // A keystroke re-renders App (the input buffer is App state) but leaves
    // items/committedCount referentially identical, so the grouping is memoized
    // on exactly those inputs: recomputing groupItems over the whole committed
    // transcript on every keypress was O(transcript) wasted work per character,
    // and it handed <Static> and the memoized item views fresh identities each
    // time, defeating their bail-out. Stable inputs → stable units → the slow
    // per-frame redraw that made long transcripts flicker goes away.
    const committedRef = useRef<CommittedUnits>(NO_COMMITTED_UNITS);
    const committedUnits = useMemo(() => {
        committedRef.current = extendCommitted(
            committedRef.current,
            items,
            committedCount,
            verbose,
        );
        return committedRef.current.units;
    }, [items, committedCount, verbose]);
    const dynamicUnits = useMemo(
        () => groupItems(items.slice(committedCount), verbose),
        [items, committedCount, verbose],
    );
    const dynamicItems = useMemo(() => items.slice(committedCount), [items, committedCount]);

    // While a tool is mid-execution, its own running indicator (and progress
    // panel for Task) signals liveness — the generic Thinking spinner becomes
    // misleading and visually competes with the tool entry.
    const hasRunningTool = dynamicItems.some(
        (item) => item.kind === "toolCall" && item.entry.status === "running",
    );
    const hasLiveThinking = dynamicItems.some(
        (item) => item.kind === "thinking" && item.status === "live",
    );

    const lastCommitted = committedUnits[committedUnits.length - 1];
    const lastUnit = dynamicUnits[dynamicUnits.length - 1] ?? lastCommitted;
    const showStreamingText = streaming && !hasRunningTool && streamingText.length > 0;
    const showThinking = streaming && !hasRunningTool && !showStreamingText && !hasLiveThinking;
    const afterTool = lastUnit !== undefined && !endsWithBlank(lastUnit);

    return (
        <>
            <Static items={committedUnits as RenderUnit[]}>
                {(unit, index) => (
                    <Box key={unit.key}>
                        <RenderUnitView
                            unit={unit}
                            prev={committedUnits[index - 1]}
                            expanded={verbose}
                        />
                    </Box>
                )}
            </Static>
            <Box flexDirection="column">
                {dynamicUnits.map((unit, i) => (
                    <RenderUnitView
                        key={unit.key}
                        unit={unit}
                        prev={i === 0 ? lastCommitted : dynamicUnits[i - 1]}
                        expanded={verbose}
                    />
                ))}
                {showStreamingText ? (
                    <Box marginTop={afterTool ? 1 : 0}>
                        <AssistantLine content={streamingText} continues={streamingContinues} />
                    </Box>
                ) : showThinking ? (
                    <Thinking />
                ) : (
                    afterTool && <Text> </Text>
                )}
            </Box>
        </>
    );
};

// Wrapped so a keystroke that only changes App's input buffer — leaving Chat's
// props (items, committedCount, streamingText, streaming, verbose) referentially
// unchanged — skips this subtree entirely instead of re-running the grouping and
// reconciling the whole committed transcript. Props are all stable references
// from App's useState, so the default shallow compare bails out correctly.
export const Chat = memo(ChatInner);
Chat.displayName = "Chat";
