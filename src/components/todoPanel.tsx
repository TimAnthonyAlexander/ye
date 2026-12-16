import { Box, Text } from "ink";
import type { TodoItem } from "../tools/index.ts";
import { theme } from "../ui/theme.ts";

interface TodoPanelProps {
    readonly todos: readonly TodoItem[];
}

// The panel renders the model's raw TodoWrite arguments, which reach it before
// the tool validates them, so an unrecognised status must not throw here.
const glyph = (status: string): { ch: string; color: string | undefined } => {
    switch (status) {
        case "completed":
            return { ch: "✓", color: theme.success };
        case "in_progress":
            return { ch: "•", color: theme.warning };
        default:
            return { ch: "·", color: theme.muted };
    }
};

export const TodoPanel = ({ todos }: TodoPanelProps) => {
    if (todos.length === 0) return null;
    return (
        <Box
            flexDirection="column"
            borderStyle="single"
            borderColor={theme.muted}
            paddingX={1}
            marginBottom={1}
        >
            <Text bold dimColor>
                todos
            </Text>
            {todos.map((t, i) => {
                const { ch, color } = glyph(t.status);
                return (
                    <Box key={i}>
                        <Text color={color}>{ch} </Text>
                        <Text dimColor={t.status === "completed"}>{t.content}</Text>
                    </Box>
                );
            })}
        </Box>
    );
};
