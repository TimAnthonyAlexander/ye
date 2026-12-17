import { Box, Text } from "ink";
import { memo } from "react";
import { theme } from "../ui/theme.ts";
import { wordmarkRows } from "./wordmark.ts";

// Two-tone like a mark that reads in one glance: the `y` muted, the `e` in the
// terminal's own foreground, counters shaded a step off the background.
export const Wordmark = memo(() => (
    <Box flexDirection="column" flexShrink={0}>
        {wordmarkRows({ y: theme.muted, e: undefined, shade: theme.surfaceRaised }).map(
            (runs, i) => (
                <Text key={i}>
                    {runs.map((run, j) => (
                        <Text
                            key={j}
                            {...(run.color !== undefined ? { color: run.color } : {})}
                            {...(run.backgroundColor !== undefined
                                ? { backgroundColor: run.backgroundColor }
                                : {})}
                        >
                            {run.text}
                        </Text>
                    ))}
                </Text>
            ),
        )}
    </Box>
));
Wordmark.displayName = "Wordmark";
