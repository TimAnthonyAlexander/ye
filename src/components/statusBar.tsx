import { Box, Text } from "ink";
import { useEffect, useState } from "react";
import type { PermissionMode } from "../config/index.ts";
import type { PlanUsage, SeatProvider } from "../dario/usage.ts";
import type { UpdateStatus } from "../update/check.ts";
import { formatGoalAge } from "../pipeline/goal.ts";
import { onCopy } from "../ui/screen.ts";
import { theme } from "../ui/theme.ts";
import { planUsageBlock } from "./planUsageLayout.ts";
import { buildStatusParts, type Line, layoutStatus } from "./statusLayout.ts";

export { formatPct, formatUsd, usageRole } from "./statusLayout.ts";

export const formatK = (n: number): string => {
    if (n < 1000) return String(n);
    if (n < 10_000) return `${(n / 1000).toFixed(1)}K`;
    if (n < 1_000_000) return `${Math.round(n / 1000)}K`;
    if (n < 10_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    return `${Math.round(n / 1_000_000)}M`;
};

export interface PlanReading {
    readonly provider: SeatProvider;
    readonly usage: PlanUsage | null;
}

interface StatusBarProps {
    readonly columns: number;
    readonly mode: PermissionMode;
    readonly providerId: string;
    readonly modelLabel: string;
    readonly cwd: string;
    readonly streaming: boolean;
    readonly queuedCount?: number;
    readonly contextPct: number | null;
    readonly costUsd: number | null;
    readonly costIsApiEquivalent: boolean;
    readonly branch: string | null;
    readonly dirty: boolean;
    readonly updateStatus?: UpdateStatus | null;
    readonly bgTaskCount?: number;
    readonly monitorCount?: number;
    readonly goalSince?: number | null;
    readonly plan?: PlanReading | null;
    readonly now?: number;
    // The home screen shows mode, model and folder itself; only the plan
    // block is drawn there.
    readonly planOnly?: boolean;
}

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
                {...(s.role !== undefined ? { color: theme[s.role] } : {})}
                dimColor={s.dim === true}
                bold={s.bold === true}
            >
                {s.text}
            </Text>
        ))}
    </Text>
);

export const StatusBar = ({
    columns,
    mode,
    providerId,
    modelLabel,
    cwd,
    streaming,
    queuedCount = 0,
    contextPct,
    costUsd,
    costIsApiEquivalent,
    branch,
    dirty,
    updateStatus,
    bgTaskCount = 0,
    monitorCount = 0,
    goalSince = null,
    plan = null,
    now = Date.now(),
    planOnly = false,
}: StatusBarProps) => {
    const parts = buildStatusParts({
        mode,
        providerId,
        modelLabel,
        contextPct,
        costUsd,
        costIsApiEquivalent,
        branch,
        dirty,
        cwd,
        streaming,
        queuedCount,
        bgTaskCount,
        monitorCount,
        goalAge: goalSince === null ? null : formatGoalAge(now - goalSince),
        update:
            updateStatus?.hasUpdate === true
                ? { current: updateStatus.current, latest: updateStatus.latest }
                : null,
    });
    const copied = useCopied();
    const lines = planOnly ? [] : layoutStatus(parts, columns);
    const planLines =
        plan === null ? [] : planUsageBlock(plan.usage, plan.provider, columns, now, planOnly);
    return (
        <Box flexDirection="column">
            {lines.map((line, i) =>
                i === 0 && copied ? (
                    <Box key={`s${i}`}>
                        <Box flexGrow={1} flexShrink={1}>
                            <LineView line={line} />
                        </Box>
                        <Text color={theme.success} dimColor>
                            {" ✓ copied"}
                        </Text>
                    </Box>
                ) : (
                    <LineView key={`s${i}`} line={line} />
                ),
            )}
            {planLines.map((line, i) => (
                <LineView key={`p${i}`} line={line} />
            ))}
        </Box>
    );
};
