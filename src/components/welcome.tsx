import { Box, Text } from "ink";
import type { ReactNode } from "react";
import { theme } from "../ui/theme.ts";
import { Wordmark } from "./homeBanner.tsx";

export interface WelcomeLine {
    readonly text: string;
    readonly tone: "plain" | "error";
}

// Above the prompt: the mark, one line on what this is, and where the user is.
export const WelcomeHero = ({
    steps,
    current,
    mark,
}: {
    readonly steps: readonly string[];
    readonly current: number;
    readonly mark: boolean;
}) => (
    <Box flexDirection="column" alignItems="center" marginBottom={1}>
        {mark && (
            <Box marginBottom={1}>
                <Wordmark />
            </Box>
        )}
        <Box flexDirection="column" alignItems="center">
            <Text bold>Welcome to Ye</Text>
            <Text dimColor>
                Choose where your model runs. /provider and /model change it later.
            </Text>
        </Box>
        <Box marginTop={1}>
            <Text>
                {steps.map((label, i) => (
                    <Text key={label}>
                        {i > 0 && <Text dimColor>{"  ›  "}</Text>}
                        {i === current ? (
                            <Text color={theme.accent} bold>
                                {label}
                            </Text>
                        ) : (
                            <Text dimColor={i > current}>{label}</Text>
                        )}
                    </Text>
                ))}
            </Text>
        </Box>
    </Box>
);

// Rows the hero takes with and without the mark.
const HERO_ROWS = { mark: 10, plain: 5 } as const;
// The provider list needs this many rows besides its items: the panel's
// padding, title, hints and the gaps between groups.
const LIST_CHROME_ROWS = 11;
const MARK_MIN_ROWS = 36;

// How the welcome fits a terminal `rows` tall: the mark only where the full
// list still fits under it, and as many list rows as are left, so a short
// terminal scrolls the list instead of cutting off its keys.
export const welcomeFit = (rows: number): { readonly mark: boolean; readonly listRows: number } => {
    const mark = rows >= MARK_MIN_ROWS;
    const free = rows - 1 - HERO_ROWS[mark ? "mark" : "plain"] - LIST_CHROME_ROWS;
    return { mark, listRows: Math.max(4, Math.min(14, free)) };
};

// The whole welcome as one block centred both ways. The home screen's hero
// splits the free rows evenly above and below the input, which cut the
// greeting off whenever the prompt was tall.
export const WelcomeScreen = ({
    rows,
    width,
    steps,
    current,
    lines,
    children,
}: {
    readonly rows: number;
    readonly width: number;
    readonly steps: readonly string[];
    readonly current: number;
    readonly lines: readonly WelcomeLine[];
    readonly children: ReactNode;
}) => (
    <Box
        height={rows - 1}
        flexDirection="column"
        justifyContent="center"
        alignItems="center"
        overflowY="hidden"
        backgroundColor={theme.background}
    >
        <Box width={width} flexDirection="column" flexShrink={0}>
            <WelcomeHero steps={steps} current={current} mark={welcomeFit(rows).mark} />
            {children}
            <WelcomeBelow lines={lines} />
        </Box>
    </Box>
);

const SHOWN_LINES = 8;

// Under the prompt: what a check said, and how far a dario setup got.
export const WelcomeBelow = ({ lines }: { readonly lines: readonly WelcomeLine[] }) => (
    <Box flexDirection="column" width="100%">
        {lines.slice(-SHOWN_LINES).map((line, i) => (
            <Text
                key={i}
                wrap="wrap"
                {...(line.tone === "error" ? { color: theme.danger } : { dimColor: true })}
            >
                {line.text}
            </Text>
        ))}
    </Box>
);
