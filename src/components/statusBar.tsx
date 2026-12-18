import { Box, Text } from "ink";
import { useEffect, useState } from "react";
import type { PermissionMode } from "../config/index.ts";
import type { UpdateStatus } from "../update/check.ts";
import { formatGoalAge } from "../pipeline/goal.ts";
import { useAnimationTime } from "../ui/clock.ts";
import { onCopy } from "../ui/screen.ts";
import { theme } from "../ui/theme.ts";
import { footerRows, type PlanReading } from "./footerLayout.ts";
import { EDGE_MARGIN, PANEL_CHROME_COLS } from "./panel.tsx";
import { composerLine, type Line } from "./statusLayout.ts";

export type { PlanReading } from "./footerLayout.ts";
export { formatPct, formatUsd, usageRole } from "./statusLayout.ts";

export const formatK = (n: number): string => {
    if (n < 1000) return String(n);
    if (n < 10_000) return `${(n / 1000).toFixed(1)}K`;
    if (n < 1_000_000) return `${Math.round(n / 1000)}K`;
    if (n < 10_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    return `${Math.round(n / 1_000_000)}M`;
};

const COPIED_MS = 2000;

const useCopied = (): boolean => {
    const [copied, setCopied] = useState(false);
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const off = onCopy(() => {
            setCopied(true);
            clearTimeout(timer);
            timer = setTimeout(() => setCopied(false), COPIED_MS);
        });
        return () => {
            off();
            clearTimeout(timer);
        };
    }, []);
    return copied;
};

const LineView = ({ line }: { readonly line: Line }) => (
    <Text wrap="truncate-end">
        {line.map((s, i) => (
            <Text
                key={i}
                {...(s.color !== undefined
                    ? { color: s.color }
                    : s.role !== undefined
                      ? { color: theme[s.role] }
                      : {})}
                dimColor={s.dim === true}
                bold={s.bold === true}
            >
                {s.text}
            </Text>
        ))}
    </Text>
);

const SplitRow = ({ left, right }: { readonly left: Line; readonly right: Line }) => (
    <Box flexGrow={1}>
        <Box flexGrow={1} flexShrink={1}>
            <LineView line={left} />
        </Box>
        {right.length > 0 && (
            <Box flexShrink={0} marginLeft={1}>
                <LineView line={right} />
            </Box>
        )}
    </Box>
);

interface ComposerStatusProps {
    // The composer's content width.
    readonly width: number;
    readonly mode: PermissionMode;
    readonly providerId: string;
    readonly modelLabel: string;
    readonly contextPct: number | null;
    readonly streaming: boolean;
    readonly queuedCount?: number;
    readonly bgTaskCount?: number;
    readonly monitorCount?: number;
    readonly goalSince?: number | null;
    readonly now?: number;
}

// The composer's last row: mode, model and provider on the left; what is going
// on in the conversation on the right. The clock runs only while streaming, so
// an idle prompt costs no wakeups.
export const ComposerStatus = (props: ComposerStatusProps) =>
    props.streaming ? <AnimatedComposerStatus {...props} /> : <ComposerStatusRow {...props} />;

const AnimatedComposerStatus = (props: ComposerStatusProps) => (
    <ComposerStatusRow {...props} animationMs={useAnimationTime()} />
);

const ComposerStatusRow = ({
    width,
    mode,
    providerId,
    modelLabel,
    contextPct,
    streaming,
    animationMs = 0,
    queuedCount = 0,
    bgTaskCount = 0,
    monitorCount = 0,
    goalSince = null,
    now = Date.now(),
}: ComposerStatusProps & { readonly animationMs?: number }) => {
    const { left, right } = composerLine(
        {
            mode,
            providerId,
            modelLabel,
            contextPct,
            streaming,
            animationMs,
            queuedCount,
            bgTaskCount,
            monitorCount,
            goalAge: goalSince === null ? null : formatGoalAge(now - goalSince),
        },
        width,
    );
    return <SplitRow left={left} right={right} />;
};

interface StatusBarProps {
    readonly columns: number;
    readonly cwd: string;
    readonly costUsd: number | null;
    readonly costIsApiEquivalent: boolean;
    readonly branch: string | null;
    readonly dirty: boolean;
    readonly updateStatus?: UpdateStatus | null;
    readonly plan?: PlanReading | null;
    readonly now?: number;
    // The home screen shows the folder and branch itself; only the plan's
    // accounts are drawn there.
    readonly planOnly?: boolean;
}

// Under the composer, its text lined up with the composer's.
export const StatusBar = ({
    columns,
    cwd,
    costUsd,
    costIsApiEquivalent,
    branch,
    dirty,
    updateStatus,
    plan = null,
    now = Date.now(),
    planOnly = false,
}: StatusBarProps) => {
    const copied = useCopied();
    const rows = footerRows(
        {
            cwd,
            branch,
            dirty,
            costUsd,
            costIsApiEquivalent,
            update:
                updateStatus?.hasUpdate === true
                    ? { current: updateStatus.current, latest: updateStatus.latest }
                    : null,
        },
        plan,
        columns - PANEL_CHROME_COLS,
        now,
        planOnly,
    );
    return (
        <Box flexDirection="column" paddingLeft={EDGE_MARGIN + 2} paddingRight={EDGE_MARGIN + 1}>
            {rows.map((row, i) => (
                <SplitRow
                    key={i}
                    left={
                        i === 0 && copied
                            ? [...row.left, { text: " ✓ copied", role: "success", dim: true }]
                            : row.left
                    }
                    right={row.right}
                />
            ))}
        </Box>
    );
};
