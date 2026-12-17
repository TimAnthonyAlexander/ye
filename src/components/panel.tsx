import { Box, Text } from "ink";
import type { ComponentProps, ReactNode } from "react";
import { theme } from "../ui/theme.ts";

type CustomBorder = Exclude<NonNullable<ComponentProps<typeof Box>["borderStyle"]>, string>;

// Only the left edge is drawn; it is the panel's accent bar, and spans the
// padding rows too.
const BAR: CustomBorder = {
    topLeft: " ",
    top: " ",
    topRight: " ",
    right: " ",
    bottomRight: " ",
    bottom: " ",
    bottomLeft: " ",
    left: "▎",
};

// Columns a panel takes from its content: the bar and one cell of padding on
// either side.
export const PANEL_CHROME_COLS = 3;
// Rows it adds around its content.
export const PANEL_CHROME_ROWS = 2;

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
        <Box
            width="100%"
            marginBottom={marginBottom}
            flexDirection="column"
            backgroundColor={fill}
            borderStyle={BAR}
            borderTop={false}
            borderRight={false}
            borderBottom={false}
            borderLeftColor={bar}
            borderLeftBackgroundColor={fill}
            paddingX={1}
            paddingY={1}
        >
            {children}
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
