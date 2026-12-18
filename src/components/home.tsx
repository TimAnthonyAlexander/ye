import { Box, Text, useInput } from "ink";
import { memo, useEffect, useState } from "react";
import { resolveTitle, type SessionSummary } from "../storage/index.ts";
import { formatRelativeTime, RELATIVE_TIME_WIDTH } from "../ui/relativeTime.ts";
import { theme } from "../ui/theme.ts";
import { Wordmark } from "./homeBanner.tsx";
import { EDGE_MARGIN } from "./panel.tsx";

const VISIBLE_INITIAL = 5;
const VISIBLE_EXPANDED = 20;
// The hero column: wide enough for a long prompt, narrow enough that the eye
// takes in the mark, the input and the recents as one block.
const HERO_MAX_WIDTH = 80;

// Below these terminal sizes the hero would crowd out its own content. App
// reads these to gate the Home render.
export const HOME_MIN_COLS = 44;
export const HOME_MIN_ROWS = 24;

export const heroWidth = (columns: number): number => Math.min(HERO_MAX_WIDTH, columns - 4);

// Above the input: the mark and its credit.
export const HomeHero = memo(() => (
    <Box flexDirection="column" alignItems="center" marginBottom={1}>
        <Wordmark />
        <Box marginTop={1}>
            <Text dimColor>by Tim Anthony Alexander</Text>
        </Box>
    </Box>
));
HomeHero.displayName = "HomeHero";

interface HomeBelowProps {
    readonly cwd: string;
    readonly branch: string | null;
    readonly recents: readonly SessionSummary[];
    readonly recentsLoaded: boolean;
    readonly tip: string;
    readonly version: string;
    readonly inputEmpty: boolean;
    readonly onResume: (sessionId: string) => void;
}

const Hint = ({ k, action }: { readonly k: string; readonly action: string }) => (
    <Text>
        {"  "}
        {k}
        <Text dimColor> {action}</Text>
    </Text>
);

// Lined up with the rows the list draws when it opens.
export const closedRecentsLabel = (count: number): string =>
    `${" ".repeat(MARKER_WIDTH)}↓ ${count} recent session${count === 1 ? "" : "s"}`;

// Under the input: where you are and the keys on one line, then the recents,
// closed until asked for.
export const HomeBelow = memo(
    ({
        cwd,
        branch,
        recents,
        recentsLoaded,
        tip,
        version,
        inputEmpty,
        onResume,
    }: HomeBelowProps) => {
        const [selectedIndex, setSelectedIndex] = useState(-1);
        const [showMore, setShowMore] = useState(false);

        const visibleCount = Math.min(
            recents.length,
            showMore ? VISIBLE_EXPANDED : VISIBLE_INITIAL,
        );
        const visible = recents.slice(0, visibleCount);
        const hasMore = !showMore && recents.length > VISIBLE_INITIAL;

        // Clamp selection if recents shrink (e.g., after /clear refetch).
        useEffect(() => {
            if (selectedIndex >= visibleCount) {
                setSelectedIndex(visibleCount - 1);
            }
        }, [visibleCount, selectedIndex]);

        // The list is shown only while a row is selected: ↓ from the input
        // opens it, ↑ off its first row or typing closes it again.
        const open = selectedIndex >= 0;
        useEffect(() => {
            if (inputEmpty) return;
            setSelectedIndex(-1);
            setShowMore(false);
        }, [inputEmpty]);

        useInput(
            (_input, key) => {
                if (key.downArrow) {
                    if (visibleCount === 0) return;
                    if (selectedIndex < visibleCount - 1) {
                        setSelectedIndex(selectedIndex + 1);
                        return;
                    }
                    if (hasMore) setShowMore(true);
                    return;
                }
                if (key.upArrow) {
                    if (selectedIndex === 0) setShowMore(false);
                    if (selectedIndex > -1) setSelectedIndex(selectedIndex - 1);
                    return;
                }
                if (key.return) {
                    if (selectedIndex < 0) return;
                    const target = visible[selectedIndex];
                    if (target) onResume(target.sessionId);
                }
            },
            { isActive: inputEmpty },
        );

        return (
            <Box flexDirection="column" width="100%" paddingX={EDGE_MARGIN}>
                <Box justifyContent="space-between">
                    <Box flexShrink={1} minWidth={0}>
                        <Text dimColor wrap="truncate-end">
                            {branch !== null ? `${cwd} · ${branch}` : cwd}
                        </Text>
                    </Box>
                    <Box flexShrink={0}>
                        {recents.length > 0 && <Hint k={open ? "↑↓" : "↓"} action="recent" />}
                        <Hint k="shift+tab" action="mode" />
                        <Hint k="/" action="commands" />
                    </Box>
                </Box>
                {open ? (
                    <Box marginTop={1} flexDirection="column">
                        <RecentList
                            recentsLoaded={recentsLoaded}
                            visible={visible}
                            selectedIndex={selectedIndex}
                            hasMore={hasMore}
                            totalCount={recents.length}
                        />
                    </Box>
                ) : (
                    recents.length > 0 && (
                        <Box marginTop={1}>
                            <Text dimColor>{closedRecentsLabel(recents.length)}</Text>
                        </Box>
                    )
                )}
                <Box marginTop={1} justifyContent="space-between">
                    <Box flexShrink={1} minWidth={0}>
                        <Text dimColor wrap="truncate-end">
                            Tip: {tip}
                        </Text>
                    </Box>
                    <Box flexShrink={0} marginLeft={2}>
                        <Text dimColor>v{version}</Text>
                    </Box>
                </Box>
            </Box>
        );
    },
);
HomeBelow.displayName = "HomeBelow";

const MARKER_WIDTH = 3;

const headlineFor = (s: SessionSummary): string => {
    const title = resolveTitle(s.title, s.preview);
    return title.length > 0 ? title : `${s.userMessageCount} msg`;
};

export interface RecentListProps {
    readonly recentsLoaded: boolean;
    readonly visible: readonly SessionSummary[];
    readonly selectedIndex: number;
    readonly hasMore: boolean;
    readonly totalCount: number;
}

export const RecentList = memo(
    ({ recentsLoaded, visible, selectedIndex, hasMore, totalCount }: RecentListProps) => {
        if (!recentsLoaded) {
            return <Text dimColor> loading…</Text>;
        }
        if (visible.length === 0) {
            return <Text dimColor> no sessions yet</Text>;
        }
        return (
            <Box flexDirection="column">
                {visible.map((s, i) => {
                    const selected = i === selectedIndex;
                    const stamp = formatRelativeTime(s.modifiedAt);
                    const headline = headlineFor(s);
                    // A tinted strip marks the selected row; the arrow is the
                    // fallback where no tint can be drawn.
                    const tinted = selected && theme.selection !== undefined;
                    return (
                        <Box
                            key={s.sessionId}
                            backgroundColor={tinted ? theme.selection : undefined}
                        >
                            <Box width={MARKER_WIDTH} flexShrink={0}>
                                <Text color={theme.accent}>
                                    {selected && !tinted ? " ▸ " : "   "}
                                </Text>
                            </Box>
                            <Box width={RELATIVE_TIME_WIDTH + 1} flexShrink={0}>
                                <Text dimColor>{stamp}</Text>
                            </Box>
                            <Box flexGrow={1} flexShrink={1} minWidth={0}>
                                <Text
                                    dimColor={!selected}
                                    color={selected && !tinted ? theme.accent : undefined}
                                    wrap="truncate-end"
                                >
                                    {headline}
                                </Text>
                            </Box>
                        </Box>
                    );
                })}
                {hasMore && (
                    <Box>
                        <Text dimColor> ↓ load {totalCount - visible.length} more</Text>
                    </Box>
                )}
            </Box>
        );
    },
);
RecentList.displayName = "RecentList";
