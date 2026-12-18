import { Box, Text } from "ink";
import type { ComponentProps, ReactNode } from "react";
import { theme } from "../ui/theme.ts";

type CustomBorder = Exclude<NonNullable<ComponentProps<typeof Box>["borderStyle"]>, string>;

// The accent bar is a column of its own on the terminal's background, capped
// half a row above and below the content to match the fill.
const BAR: CustomBorder = {
    topLeft: "╻",
    top: "",
    topRight: "",
    right: "",
    bottomRight: "",
    bottom: "",
    bottomLeft: "╹",
    left: "┃",
};

// The fill reaches half a row past the content: a lower half block above it, an
// upper half block below, in the fill's colour on the terminal's background.
const HALF_ROWS: CustomBorder = {
    topLeft: "",
    top: "▄",
    topRight: "",
    right: "",
    bottomRight: "",
    bottom: "▀",
    bottomLeft: "",
    left: "",
};

// Columns a panel and a transcript line keep free at either edge of the screen.
export const EDGE_MARGIN = 1;
// Columns a panel takes from its content: the edge margins, the bar and one
// cell of padding on either side.
export const PANEL_CHROME_COLS = 2 * EDGE_MARGIN + 3;
// Rows it adds around its content.
export const PANEL_CHROME_ROWS = 2;

// Columns a transcript line starts after the edge margin: the column the text
// in a panel starts at, so the page has one left edge.
export const LINE_INDENT = 2;

// The width a transcript line gets inside the edge margins and the indent.
export const lineColumns = (columns: number): number => columns - 2 * EDGE_MARGIN - LINE_INDENT;

interface PanelProps {
    readonly bar: string | undefined;
    // A prompt waiting on the user, one step further off the background than
    // the input under it.
    readonly raised?: boolean;
    readonly marginBottom?: number;
    readonly children: ReactNode;
}

// A block one step off the terminal's background with an accent bar on its
// left. Where the background is unknown the fill is left out and the bar alone
// marks the block.
export const Panel = ({ bar, raised = false, marginBottom = 0, children }: PanelProps) => {
    const fill = raised ? theme.surfaceRaised : theme.surface;
    return (
        <Box marginX={EDGE_MARGIN} marginBottom={marginBottom}>
            <Box flexShrink={0} borderStyle={BAR} borderRight={false} borderColor={bar} />
            {fill === undefined ? (
                <Box flexDirection="column" flexGrow={1} paddingX={1} paddingY={1}>
                    {children}
                </Box>
            ) : (
                <Box
                    flexDirection="column"
                    flexGrow={1}
                    borderStyle={HALF_ROWS}
                    borderLeft={false}
                    borderRight={false}
                    borderColor={fill}
                >
                    <Box flexDirection="column" backgroundColor={fill} paddingX={1}>
                        {children}
                    </Box>
                </Box>
            )}
        </Box>
    );
};

// A row in a list the user moves through. The current one is a tinted strip;
// without a tint to draw, a marker in the gutter says which it is.
export const SelectRow = ({
    active,
    children,
}: {
    readonly active: boolean;
    readonly children: ReactNode;
}) => (
    <Box width="100%" backgroundColor={active ? theme.selection : undefined}>
        <Text color={theme.accent}>{active && theme.selection === undefined ? "› " : "  "}</Text>
        <Box flexDirection="column" flexGrow={1}>
            {children}
        </Box>
    </Box>
);

// A key drawn as a small label, so it reads as a key and not as prose.
export const KeyChip = ({ children }: { readonly children: string }) =>
    theme.selection === undefined ? (
        <Text bold>{children}</Text>
    ) : (
        <Text backgroundColor={theme.selection}>{` ${children} `}</Text>
    );

export type Hint = readonly [key: string, action: string];

export const KeyHints = ({ hints }: { readonly hints: readonly Hint[] }) => (
    <Text wrap="truncate">
        {hints.map(([key, action], i) => (
            <Text key={key}>
                {i > 0 ? "   " : ""}
                <KeyChip>{key}</KeyChip>
                <Text dimColor>{` ${action}`}</Text>
            </Text>
        ))}
    </Text>
);
