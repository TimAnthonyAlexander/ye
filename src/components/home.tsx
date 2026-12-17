import { Box, Text, useInput, useWindowSize } from "ink";
import { memo, useEffect, useState } from "react";
import { resolveTitle, type SessionSummary } from "../storage/index.ts";
import { formatRelativeTime, RELATIVE_TIME_WIDTH } from "../ui/relativeTime.ts";
import { HomeBanner } from "./homeBanner.tsx";
import { theme } from "../ui/theme.ts";

const VISIBLE_INITIAL = 5;
const VISIBLE_EXPANDED = 20;
// Recent titles stop spreading here; past it the eye has to travel too far
// from the date to the title.
const MAX_WIDTH = 100;

// Below these terminal sizes the home block would either crowd out the input
// or truncate its own content. App reads these to gate the Home render.
export const HOME_MIN_COLS = 44;
export const HOME_MIN_ROWS = 24;

interface HomeProps {
    readonly version: string;
    readonly username: string | null;
    readonly cwd: string;
    readonly providerId: string;
    readonly model: string;
    readonly recents: readonly SessionSummary[];
    readonly recentsLoaded: boolean;
    readonly tip: string;
    readonly inputEmpty: boolean;
    readonly onResume: (sessionId: string) => void;
}

const MARKER_WIDTH = 3;

const headlineFor = (s: SessionSummary): string => {
    const title = resolveTitle(s.title, s.preview);
    return title.length > 0 ? title : `${s.userMessageCount} msg`;
};

export const Home = memo(
    ({
        version,
        username,
        cwd,
        providerId,
        model,
        recents,
        recentsLoaded,
        tip,
        inputEmpty,
        onResume,
    }: HomeProps) => {
        const [selectedIndex, setSelectedIndex] = useState(-1);
        const [showMore, setShowMore] = useState(false);

        const { columns } = useWindowSize();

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

        const greeting = username ? `Welcome back, ${username}.` : "Welcome to Ye.";

        return (
            <Box flexDirection="column" paddingY={1} width={Math.min(columns, MAX_WIDTH)}>
                <Box>
                    <HomeBanner />
                    <Box flexDirection="column" marginLeft={3} flexShrink={1} minWidth={0}>
                        <Text wrap="truncate-end">
                            <Text bold>Ye</Text>
                            <Text dimColor>
                                {" "}
                                v{version} · {greeting}
                            </Text>
                        </Text>
                        <Text dimColor wrap="truncate-end">
                            {providerId} · {model}
                        </Text>
                        <Text dimColor wrap="truncate-end">
                            {cwd}
                        </Text>
                    </Box>
                </Box>

                <Box marginTop={1} flexDirection="column">
                    <Text bold dimColor>
                        Recent
                    </Text>
                    <RecentList
                        recentsLoaded={recentsLoaded}
                        visible={visible}
                        selectedIndex={selectedIndex}
                        hasMore={hasMore}
                        totalCount={recents.length}
                    />
                </Box>

                <Box marginTop={1}>
                    <Text dimColor wrap="truncate-end">
                        Tip: {tip}
                    </Text>
                </Box>

                <Text dimColor wrap="truncate-end">
                    Start typing · <Text color={theme.accent}>↑↓</Text> pick ·{" "}
                    <Text color={theme.accent}>↵</Text> resume ·{" "}
                    <Text color={theme.accent}>/help</Text>
                </Text>
            </Box>
        );
    },
);
Home.displayName = "Home";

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
            return <Text dimColor> no sessions yet — type below to start one.</Text>;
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
                                <Text dimColor={!selected}>{stamp}</Text>
                            </Box>
                            <Box flexGrow={1} flexShrink={1} minWidth={0}>
                                <Text
                                    color={selected && !tinted ? theme.accent : undefined}
                                    bold={selected}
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
