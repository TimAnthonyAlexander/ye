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

// Shared by committed assistant messages AND the in-progress streaming view
// in chat.tsx — keep a single source of truth so the two paths can't drift.
// A reply becomes items a paragraph at a time; every piece after the
// first `continues` it and draws no bullet, so the pieces read as one reply.
export const AssistantLine = ({
    content,
    continues = false,
}: {
    content: string;
    continues?: boolean;
}) => {
    const { stdout } = useStdout();
    const cols = columnsOf(stdout);
    const blocks = splitBlocks(content);
    const bullet = <Text color={theme.success}>{"● "}</Text>;
    if (!blocks.some((b) => b.kind === "table")) {
        return (
            <Box marginBottom={1}>
                <Text>
                    {!continues && bullet}
                    <InlineMarkdown content={content} />
                </Text>
            </Box>
        );
    }
    return (
        <Box marginBottom={1} flexDirection="column">
            {blocks.map((block, i) => {
                const lead = i === 0 && !continues;
                if (block.kind === "text") {
                    return (
                        <Text key={i}>
                            {lead && bullet}
                            <InlineMarkdown content={block.text} />
                        </Text>
                    );
                }
                return (
                    <Box key={i}>
                        {lead && bullet}
                        <MarkdownTable table={block.table} width={cols - 2} />
                    </Box>
                );
            })}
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
