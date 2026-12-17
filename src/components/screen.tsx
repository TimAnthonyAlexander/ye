import { Box, type DOMElement } from "ink";
import type { ReactNode, Ref } from "react";

interface ScreenProps {
    // The frame's height: one less than the terminal. A frame of `rows` or more
    // makes Ink 5 clear the terminal and redraw on every frame.
    readonly rows: number;
    // The transcript: gets whatever rows the bottom leaves and clips the rest.
    readonly pane: ReactNode;
    // The pane's box, for measuring how many rows it got.
    readonly paneRef?: Ref<DOMElement>;
    // Input, status bar, agent list: always drawn whole, on the last rows.
    readonly children: ReactNode;
}

// The whole screen, exactly `rows` tall. The pane's flex basis is zero so it
// takes only the space left over, never its content's height; the bottom never
// shrinks. A bottom taller than the screen overflows upward (bottom-aligned)
// and loses its top rows, so the input stays.
export const Screen = ({ rows, pane, paneRef, children }: ScreenProps) => (
    <Box height={rows} flexDirection="column" justifyContent="flex-end" overflowY="hidden">
        <Box
            ref={paneRef}
            flexDirection="column"
            flexGrow={1}
            flexShrink={1}
            flexBasis={0}
            overflowY="hidden"
        >
            {pane}
        </Box>
        <Box flexDirection="column" flexShrink={0}>
            {children}
        </Box>
    </Box>
);
