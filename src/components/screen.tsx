import { Box, type DOMElement } from "ink";
import type { ReactNode, Ref } from "react";
import { theme } from "../ui/theme.ts";

interface ScreenProps {
    // The frame's height: one less than the terminal. A frame of `rows` or more
    // makes Ink 5 clear the terminal and redraw on every frame.
    readonly rows: number;
    // The transcript: gets whatever rows the bottom leaves and clips the rest.
    readonly pane: ReactNode;
    // The pane's box, for measuring how many rows it got.
    readonly paneRef?: Ref<DOMElement>;
    // Input and whatever waits on the user: always drawn whole.
    readonly children: ReactNode;
    // Status bar and agent list, on the last rows.
    readonly footer: ReactNode;
    // The home screen: the pane and `below` sit above and under the input, all
    // three in one centred column of this width.
    readonly hero?: { readonly width: number; readonly below: ReactNode };
}

// The whole screen, exactly `rows` tall. The pane's flex basis is zero so it
// takes only the space left over, never its content's height; the bottom never
// shrinks. A bottom taller than the screen overflows upward (bottom-aligned)
// and loses its top rows, so the input stays.
//
// Every slot is drawn in both layouts, so the input keeps its place in the
// tree, and with it its draft, when the home screen turns into the chat.
export const Screen = ({ rows, pane, paneRef, children, footer, hero }: ScreenProps) => {
    const column = hero
        ? ({ width: hero.width, alignSelf: "center" } as const)
        : ({ alignSelf: "stretch" } as const);
    return (
        <Box
            height={rows}
            flexDirection="column"
            justifyContent="flex-end"
            overflowY="hidden"
            backgroundColor={theme.background}
        >
            <Box
                ref={paneRef}
                flexDirection="column"
                flexGrow={1}
                flexShrink={1}
                flexBasis={0}
                overflowY="hidden"
                justifyContent={hero ? "flex-end" : "flex-start"}
                {...column}
            >
                {pane}
            </Box>
            <Box flexDirection="column" flexShrink={0} {...column}>
                {children}
            </Box>
            <Box
                flexDirection="column"
                flexGrow={hero ? 1 : 0}
                flexShrink={1}
                flexBasis={0}
                overflowY="hidden"
                {...column}
            >
                {hero?.below}
            </Box>
            <Box flexDirection="column" flexShrink={0}>
                {footer}
            </Box>
        </Box>
    );
};
