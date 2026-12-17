import { Box, Text } from "ink";
import { memo } from "react";
import { theme } from "../ui/theme.ts";
import { layoutTable, parseInline, type Table } from "./markdownBlocks.ts";

interface InlineMarkdownProps {
    readonly content: string;
}

export const InlineMarkdown = memo(({ content }: InlineMarkdownProps) => {
    const runs = parseInline(content);
    return (
        <>
            {runs.map((run, idx) => (
                <Text
                    key={idx}
                    bold={run.bold}
                    color={run.marker ? theme.caution : run.code ? theme.accent : undefined}
                >
                    {run.text}
                </Text>
            ))}
        </>
    );
});
InlineMarkdown.displayName = "InlineMarkdown";

interface MarkdownTableProps {
    readonly table: Table;
    readonly width: number;
}

// A table too wide for the terminal even at its narrowest columns is drawn as
// the model wrote it.
export const MarkdownTable = memo(({ table, width }: MarkdownTableProps) => {
    const lines = layoutTable(table, width);
    if (lines === null) {
        return (
            <Text>
                <InlineMarkdown content={table.source} />
            </Text>
        );
    }
    return (
        <Box flexDirection="column">
            {lines.map((line, i) => (
                <Text
                    key={i}
                    wrap="truncate-end"
                    backgroundColor={
                        line.header ? theme.surfaceRaised : line.stripe ? theme.surface : undefined
                    }
                >
                    {line.pieces.map((piece, j) => (
                        <Text
                            key={j}
                            bold={piece.bold || line.header}
                            color={piece.code ? theme.accent : undefined}
                        >
                            {piece.text}
                        </Text>
                    ))}
                </Text>
            ))}
        </Box>
    );
});
MarkdownTable.displayName = "MarkdownTable";
