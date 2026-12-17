import { Box, Text, useStdout } from "ink";
import { memo } from "react";
import type { Message } from "../providers/index.ts";
import { InlineMarkdown, MarkdownTable } from "./markdown.tsx";
import { splitBlocks } from "./markdownBlocks.ts";
import { theme } from "../ui/theme.ts";
import { columnsOf } from "../ui/tty.ts";
import { Panel } from "./panel.tsx";

interface MessageViewProps {
    readonly message: Message;
}

// Drawn the way the input draws the draft, so a sent message looks like what
// was typed.
const UserBubble = ({ content }: { content: string }) => (
    <Panel bar={theme.accent} marginBottom={1}>
        <Text>{content.length > 0 ? content : " "}</Text>
    </Panel>
);

// A reply hangs off the gutter its bullet sits in, so wrapped lines keep the
// left edge the text in a message panel has.
export const REPLY_INDENT = 2;

// Shared by committed assistant messages AND the in-progress streaming view
// in chat.tsx — keep a single source of truth so the two paths can't drift.
// A reply becomes items a paragraph at a time; every piece after the
// first `continues` it and draws no bullet, so the pieces read as one reply.
export const AssistantLine = ({
    content,
    continues = false,
    footer,
}: {
    content: string;
    continues?: boolean;
    footer?: string | undefined;
}) => {
    const { stdout } = useStdout();
    const width = columnsOf(stdout) - REPLY_INDENT;
    return (
        <Box marginBottom={1}>
            <Box width={REPLY_INDENT} flexShrink={0}>
                {!continues && <Text color={theme.success}>●</Text>}
            </Box>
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
                {footer !== undefined && <Text dimColor>{footer}</Text>}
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
