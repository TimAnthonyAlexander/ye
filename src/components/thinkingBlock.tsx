import { Box, Text } from "ink";
import { frameAt, useAnimationTime } from "../ui/clock.ts";
import { theme } from "../ui/theme.ts";
import { expandedTextLines } from "./toolResult.ts";
import { FRAME_MS, FRAMES } from "./spinner.ts";

const TAIL_LINES = 5;
const TAIL_WIDTH = 100;

const tailOf = (text: string): readonly string[] => {
    const lines = text
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
    const last = lines.slice(-TAIL_LINES);
    return last.map((l) => (l.length > TAIL_WIDTH ? `${l.slice(0, TAIL_WIDTH - 1)}…` : l));
};

const formatElapsed = (ms: number): string => {
    const sec = Math.max(0, Math.floor(ms / 1000));
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s === 0 ? `${m}m` : `${m}m ${s}s`;
};

interface LiveProps {
    readonly content: string;
    readonly startedAt: number;
    readonly verbose: boolean;
}

// The reasoning tail is drawn only in verbose (Ctrl+O); collapsed, a live think
// is its one spinner line.
export const ThinkingLive = ({ content, startedAt, verbose }: LiveProps) => {
    const elapsed = Math.max(0, useAnimationTime() - startedAt);
    const frame = frameAt(elapsed, FRAME_MS, FRAMES.length);
    const elapsedSec = Math.floor(elapsed / 1000);

    const tail = verbose ? tailOf(content) : [];

    return (
        <Box flexDirection="column">
            <Box>
                <Text color={theme.thinking}>{FRAMES[frame]}</Text>
                <Text bold color={theme.thinking}>
                    {" "}
                    Thinking…
                </Text>
                <Text dimColor> ({elapsedSec}s)</Text>
            </Box>
            {tail.length > 0 && (
                <Box flexDirection="column" marginLeft={2}>
                    {tail.map((line, i) => (
                        <Text key={i} dimColor>
                            {line}
                        </Text>
                    ))}
                </Box>
            )}
        </Box>
    );
};

interface DoneProps {
    readonly elapsedMs: number;
    readonly content: string;
    readonly verbose: boolean;
}

// Collapsed, a think is one line, and chat.tsx has already dropped the ones
// under a second. Verbose shows every think with its text, under the same caps
// as a verbose tool result.
export const ThinkingDone = ({ elapsedMs, content, verbose }: DoneProps) => {
    const label = elapsedMs < 1000 ? "✻ Thought" : `✻ Thought for ${formatElapsed(elapsedMs)}`;
    const lines = verbose ? expandedTextLines(content) : [];
    return (
        <Box flexDirection="column">
            <Text dimColor>{label}</Text>
            {lines.length > 0 && (
                <Box flexDirection="column" marginLeft={2}>
                    {lines.map((line, i) => (
                        <Text key={i} dimColor italic>
                            {line}
                        </Text>
                    ))}
                </Box>
            )}
        </Box>
    );
};
