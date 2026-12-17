import { Box } from "ink";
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
    readonly marginBottom?: number;
    readonly children: ReactNode;
}

// A block one step off the terminal's background with an accent bar on its
// left. Where the background is unknown the fill is left out and the bar alone
// marks the block.
export const Panel = ({ bar, marginBottom = 0, children }: PanelProps) => (
    <Box
        width="100%"
        marginBottom={marginBottom}
        flexDirection="column"
        backgroundColor={theme.surface}
        borderStyle={BAR}
        borderTop={false}
        borderRight={false}
        borderBottom={false}
        borderLeftColor={bar}
        borderLeftBackgroundColor={theme.surface}
        paddingX={1}
        paddingY={1}
    >
        {children}
    </Box>
);
