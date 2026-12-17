import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";
import type { BackgroundSubagentTask } from "../subagents/background.ts";
import { theme } from "../ui/theme.ts";
import { formatElapsed } from "./transcriptBuilder.ts";
import { KeyHints } from "./panel.tsx";

const elapsedSec = (since: number): number => Math.round((Date.now() - since) / 1000);

interface SubagentTabBarProps {
    readonly tasks: readonly BackgroundSubagentTask[];
    // The conversation on screen: "main" or a task id.
    readonly openTab: string;
    // Where the cursor sits while the list has the keys. ↑↓ move it; Enter
    // opens what it is on.
    readonly highlighted: string;
    readonly onHighlight: (tab: string) => void;
    readonly onOpen: (tab: string) => void;
    readonly onKill: (taskId: string) => void;
    readonly focused: boolean;
    readonly onFocusBack: () => void;
    // Owned by App, not here: the transcript's steer composer is live at the
    // same time as this list, so both have to agree that the confirm keystroke
    // belongs to the confirm and not to the draft.
    readonly pendingKill: string | null;
    readonly onPendingKill: (taskId: string | null) => void;
}

const kindLabel = (kind: string): string => {
    switch (kind) {
        case "explore":
            return "Explore";
        case "general":
            return "Gen";
        case "verification":
            return "Verify";
        default:
            return kind;
    }
};

const statusColor = (status: string): string | undefined => {
    switch (status) {
        case "running":
            return theme.warning;
        case "completed":
            return theme.success;
        case "failed":
            return theme.danger;
        case "killed":
            return theme.highlight;
        default:
            return undefined;
    }
};

// How long a finished agent stays in the list: a clean finish only needs a
// glance, a failure or a stop is worth a minute to open and read.
export const COMPLETED_LINGER_MS = 10_000;
export const FAILED_LINGER_MS = 60_000;

type Listed = Pick<BackgroundSubagentTask, "id" | "status" | "endedAt">;

const expiresAt = (t: Listed): number | null =>
    t.status === "running" || t.endedAt === null
        ? null
        : t.endedAt + (t.status === "completed" ? COMPLETED_LINGER_MS : FAILED_LINGER_MS);

// Every running agent, every finished one still inside its linger window, and
// the one on screen whatever its age, so it is never pulled out from under you.
export const shownAgents = <T extends Listed>(
    all: readonly T[],
    now: number,
    open: string,
): readonly T[] =>
    all.filter((t) => {
        const until = expiresAt(t);
        return until === null || now < until || t.id === open;
    });

// When the list next changes on its own, for the timer that redraws it.
export const nextAgentExpiry = (all: readonly Listed[], now: number): number | null => {
    let next: number | null = null;
    for (const t of all) {
        const until = expiresAt(t);
        if (until !== null && until > now && (next === null || until < next)) next = until;
    }
    return next;
};

// Where ↑/↓ land. `null` means the list is done with the keys: ↑ off the top
// row closes the panel. ↓ off the bottom stays put rather than wrapping — a
// wrap would jump from the newest agent back to the main chat, which reads as
// having left the panel by accident.
export const moveSelection = (
    tabs: readonly string[],
    selected: string,
    direction: "up" | "down",
): string | null => {
    const index = Math.max(0, tabs.indexOf(selected));
    if (direction === "up") return index === 0 ? null : (tabs[index - 1] ?? null);
    return index < tabs.length - 1 ? (tabs[index + 1] ?? selected) : selected;
};

// Shown under the status bar whenever a subagent exists, one row per agent, so
// ↑ and ↓ move the cursor the way the list looks. Enter opens the row under it:
// the screen above then shows that agent's conversation in place of the main
// one, and "main" is the row that brings the main chat back.
export const SubagentTabBar = ({
    tasks,
    openTab,
    highlighted,
    onHighlight,
    onOpen,
    onKill,
    focused,
    onFocusBack,
    pendingKill,
    onPendingKill,
}: SubagentTabBarProps) => {
    const tabs = ["main", ...tasks.map((t) => t.id)];
    // Stopping a long-running agent by brushing a key is unrecoverable, so the
    // kill needs a second, differently-shaped keystroke. It is a Ctrl chord
    // rather than a bare `k` because plain letters now go to the steer
    // composer of whichever agent the list has open.
    const pendingTask = pendingKill === null ? undefined : tasks.find((t) => t.id === pendingKill);

    useInput((input, key) => {
        if (!focused) return;
        if (pendingKill !== null) {
            if (input === "y" || input === "Y") onKill(pendingKill);
            onPendingKill(null);
            return;
        }
        if (key.upArrow || key.downArrow) {
            const next = moveSelection(tabs, highlighted, key.upArrow ? "up" : "down");
            // ↑ off the top row is the input, which sits above the list.
            if (next === null) onFocusBack();
            else if (next !== highlighted) onHighlight(next);
            return;
        }
        if (key.return && !key.shift && !key.meta) {
            onOpen(tabs.includes(highlighted) ? highlighted : "main");
            return;
        }
        if (key.ctrl && (input === "k" || input === "\v")) {
            const task = tasks.find((t) => t.id === highlighted);
            if (task && task.status === "running") onPendingKill(task.id);
            return;
        }
    });

    // Elapsed times tick once a second while anything runs; nothing else here
    // changes on its own.
    const anyRunning = tasks.some((t) => t.status === "running");
    const [, setTick] = useState(0);
    useEffect(() => {
        if (!anyRunning) return;
        const timer = setInterval(() => setTick((n) => n + 1), 1000);
        return () => clearInterval(timer);
    }, [anyRunning]);

    return (
        <Box flexDirection="column">
            {focused && (
                <KeyHints
                    hints={[
                        ["↑↓", "select"],
                        ["enter", "open"],
                        ["ctrl+k", "stop"],
                    ]}
                />
            )}
            {tabs.map((tab) => {
                // The cursor, drawn only while the list has the keys, is a
                // tinted strip (an arrow where no tint can be drawn); the accent
                // colour marks the conversation that is open.
                const cursor = focused && tab === highlighted;
                const open = tab === openTab;
                const tinted = cursor && theme.selection !== undefined;
                const marker = <Text color={theme.accent}>{cursor && !tinted ? "› " : "  "}</Text>;
                const rowBg = tinted ? theme.selection : undefined;
                const name = (label: string) => (
                    <Text
                        color={open ? theme.accent : undefined}
                        bold={cursor}
                        dimColor={!cursor && !open}
                    >
                        {label}
                    </Text>
                );
                if (tab === "main") {
                    return (
                        <Box key="main" width="100%" backgroundColor={rowBg}>
                            {marker}
                            {name("main")}
                        </Box>
                    );
                }
                const task = tasks.find((t) => t.id === tab);
                if (!task) return null;
                const queued = task.mailbox.queued().length;
                return (
                    <Box key={tab} width="100%" backgroundColor={rowBg}>
                        {marker}
                        {name(kindLabel(task.kind))}
                        {task.status === "running" && (
                            <Text dimColor> · {formatElapsed(elapsedSec(task.startedAt))}</Text>
                        )}
                        <Text dimColor> · </Text>
                        <Text color={statusColor(task.status)} dimColor={!cursor}>
                            {task.status}
                        </Text>
                        {queued > 0 && <Text color={theme.accent}> +{queued}</Text>}
                    </Box>
                );
            })}
            {pendingTask && (
                <Box>
                    <Text color={theme.danger}>
                        stop {kindLabel(pendingTask.kind)} ({pendingTask.id})?
                    </Text>
                    <Text dimColor> y to confirm, any other key cancels</Text>
                </Box>
            )}
        </Box>
    );
};
