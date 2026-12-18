import { Box, Text, useStdout } from "ink";
import { memo } from "react";
import type { Message } from "../providers/index.ts";
import { InlineMarkdown, MarkdownTable } from "./markdown.tsx";
import { splitBlocks } from "./markdownBlocks.ts";
import { theme } from "../ui/theme.ts";
import { columnsOf } from "../ui/tty.ts";
import { lineColumns, Panel } from "./panel.tsx";
import { UltrathinkText } from "./ultrathinkText.tsx";

interface MessageViewProps {
    readonly message: Message;
}

// Drawn the way the input draws the draft, so a sent message looks like what
// was typed.
const UserBubble = ({ content }: { content: string }) => (
    <Panel bar={theme.accent} marginBottom={1}>
        <Text>{content.length > 0 ? <UltrathinkText text={content} /> : " "}</Text>
    </Panel>
);

// Messages typed while the model works, waiting for its next step: drawn as the
// one message they will be sent as, dimmed and with a muted bar so it reads as
// not sent yet.
export const QueuedMessage = ({ text, hint }: { text: string; hint: string }) => (
    <Panel bar={theme.muted} marginBottom={1}>
        <Text dimColor>
            <UltrathinkText text={text} />
        </Text>
        <Box marginTop={1}>
            <Text dimColor italic>
                {hint}
            </Text>
        </Box>
    </Panel>
);

// A reply starts, inside the edge margin, at the column the text in a message
// panel does, so the page has one left edge. The panel marks who spoke; a reply
// needs no marker.
export const REPLY_INDENT = 2;

// Shared by committed assistant messages AND the in-progress streaming view
// in chat.tsx — keep a single source of truth so the two paths can't drift.
export const AssistantLine = ({
    content,
    footer,
}: {
    content: string;
    footer?: string | undefined;
}) => {
    const { stdout } = useStdout();
    const width = lineColumns(columnsOf(stdout)) - REPLY_INDENT;
    return (
        <Box marginBottom={1} paddingLeft={REPLY_INDENT}>
            <Box flexDirection="column" width={width}>
                {splitBlocks(content).map((block, i) =>
                    block.kind === "text" ? (
                        <Text key={i}>
                            <InlineMarkdown content={block.text} />
                        </Text>
                    ) : (
                        <MarkdownTable key={i} table={block.table} width={width} />
                    ),
                )}
                {footer !== undefined && (
                    <Box marginTop={1}>
                        <Text dimColor>{footer}</Text>
                    </Box>
                )}
            </Box>
        </Box>
    );
};

export const MessageView = memo(({ message }: MessageViewProps) => {
    if (message.role === "tool" || message.role === "system") return null;
    const content = message.content ?? "";

    if (message.role === "user") {
        return <UserBubble content={content} />;
    }

    return <AssistantLine content={content} />;
});
MessageView.displayName = "MessageView";
