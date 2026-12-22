import { Box, type DOMElement, measureElement, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import { theme } from "../ui/theme.ts";
import { MarkdownBody } from "./message.tsx";
import { KeyHints, Panel, PANEL_CHROME_COLS } from "./panel.tsx";
import { Thinking } from "./thinking.tsx";

export interface Aside {
    readonly question: string;
    readonly answer: string;
    readonly status: "asking" | "done" | "failed";
    readonly error: string;
}

interface AsidePanelProps {
    readonly aside: Aside;
    readonly columns: number;
    readonly rows: number;
    readonly onClose: () => void;
}

// Rows the panel leaves for the transcript above it, the footer below it and
// its own question and key hints.
const OTHER_ROWS = 16;
const MIN_ANSWER_ROWS = 3;

// The answer to a /btw question. It never reaches the transcript: closing the
// panel is the end of it.
export const AsidePanel = ({ aside, columns, rows, onClose }: AsidePanelProps) => {
    const body = useRef<DOMElement>(null);
    const [height, setHeight] = useState(0);
    const [scroll, setScroll] = useState(0);
    const view = Math.max(MIN_ANSWER_ROWS, rows - OTHER_ROWS);
    const furthest = Math.max(0, height - view);
    const offset = Math.min(scroll, furthest);

    useEffect(() => {
        if (body.current === null) return;
        setHeight(measureElement(body.current).height);
    });

    useInput((_input, key) => {
        if (key.escape || key.return) onClose();
        else if (key.upArrow) setScroll(Math.max(0, offset - 1));
        else if (key.downArrow) setScroll(Math.min(furthest, offset + 1));
    });

    const below = furthest - offset;
    return (
        <Panel bar={theme.accent} raised marginBottom={1}>
            <Text dimColor wrap="truncate-end">
                {aside.question.replace(/\s+/g, " ")}
            </Text>
            <Box marginTop={1} flexDirection="column">
                {aside.answer.length > 0 && (
                    <Box
                        flexDirection="column"
                        overflowY="hidden"
                        marginBottom={1}
                        {...(height > view ? { height: view } : {})}
                    >
                        <Box ref={body} flexDirection="column" flexShrink={0} marginTop={-offset}>
                            <MarkdownBody
                                content={aside.answer}
                                width={columns - PANEL_CHROME_COLS}
                            />
                        </Box>
                    </Box>
                )}
                {aside.status === "asking" && aside.answer.length === 0 && <Thinking />}
                {aside.status === "failed" && (
                    <Box marginBottom={1}>
                        <Text color={theme.danger}>No answer: {aside.error}</Text>
                    </Box>
                )}
            </Box>
            <KeyHints
                hints={[
                    ["esc", aside.status === "asking" ? "cancel" : "close"],
                    ...(furthest > 0
                        ? [["↑↓", below > 0 ? `scroll · ${below} more` : "scroll"] as const]
                        : []),
                ]}
            />
        </Panel>
    );
};
