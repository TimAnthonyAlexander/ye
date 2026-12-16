import { Box, type DOMElement } from "ink";
import { useCallback, useRef, type ReactNode } from "react";

interface LiveRegionProps {
    // The most rows the frame may take: one less than the terminal height.
    readonly maxRows: number;
    readonly children: ReactNode;
}

// Keeps Ink's redrawn frame shorter than the terminal. A frame of `rows` or
// more makes Ink 5 write the screen-clear plus all of <Static> straight to
// stdout, bypassing log-update, so log-update's line count goes stale and the
// next clear erases too few lines: whatever was on screen stays, and <Static>
// prints the same content again below it. A frame taller than the cap keeps
// its bottom rows (the newest output and the input) and loses its top.
//
// Ink has no max-height prop, so the cap goes straight on the Yoga node. It is
// set during render because Ink lays out and writes the frame as React
// commits, before refs or effects run; the ref only covers the first mount.
// Overflow lands at the top because the inner box is pinned to the bottom of
// a column that is shorter than it. <Static> inside it is absolute and
// rendered on its own, so neither the cap nor the clip touches scrollback.
export const LiveRegion = ({ maxRows, children }: LiveRegionProps) => {
    const box = useRef<DOMElement | null>(null);
    box.current?.yogaNode?.setMaxHeight(maxRows);
    const attach = useCallback(
        (node: DOMElement | null) => {
            box.current = node;
            node?.yogaNode?.setMaxHeight(maxRows);
        },
        [maxRows],
    );
    return (
        <Box ref={attach} flexDirection="column" justifyContent="flex-end" overflowY="hidden">
            <Box flexDirection="column" flexShrink={0}>
                {children}
            </Box>
        </Box>
    );
};
