import { Box, Text, useStdout } from "ink";
import { memo } from "react";
import type { Message } from "../providers/index.ts";
import { InlineMarkdown, MarkdownTable } from "./markdown.tsx";
import { splitBlocks } from "./markdownBlocks.ts";
import { theme } from "../ui/theme.ts";
import { columnsOf } from "../ui/tty.ts";

interface MessageViewProps {
    readonly message: Message;
}

interface BubbleLine {
    readonly isFirst: boolean;
    readonly text: string;
}

// Word-wrap content for the user bubble. The first line is shortened by 2
// columns to leave room for the "> " prefix; subsequent lines fill `inner`.
const wrapForBubble = (content: string, inner: number): readonly BubbleLine[] => {
    const firstCap = Math.max(1, inner - 2);
    const out: BubbleLine[] = [];
    let isFirst = true;
    for (const para of content.split("\n")) {
        let s = para;
        while (true) {
            const cap = isFirst ? firstCap : inner;
            if (s.length <= cap) {
                out.push({ isFirst, text: s });
                isFirst = false;
                break;
            }
            let bp = s.lastIndexOf(" ", cap);
            if (bp <= 0) bp = cap;
            out.push({ isFirst, text: s.slice(0, bp) });
            s = s.slice(bp).replace(/^ /, "");
            isFirst = false;
        }
    }
    if (out.length === 0) out.push({ isFirst: true, text: "" });
    return out;
};

const UserBubble = ({ content }: { content: string }) => {
    const { stdout } = useStdout();
    const cols = columnsOf(stdout);
    // No outer padding — content spans full terminal width.
    const inner = Math.max(1, cols);
    const firstCap = Math.max(1, inner - 2);
    const lines = wrapForBubble(content, inner);

    return (
        <Box marginBottom={1} flexDirection="column" width="100%">
            {lines.map((line, i) => (
                <Text key={i} backgroundColor={theme.userBg}>
                    {line.isFirst ? <Text color={theme.muted}>{"> "}</Text> : null}
                    {line.text.padEnd(line.isFirst ? firstCap : inner, " ")}
                </Text>
            ))}
        </Box>
    );
};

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
