import { Box, Text } from "ink";
import { memo } from "react";
import { theme } from "../ui/theme.ts";

export const BANNER_LINES: readonly string[] = ["▙   ▟  ▛▀▀", " ▜▄▛   ▙▄▖", "  █    ▙▄▄"];

export const HomeBanner = memo(() => (
    <Box flexDirection="column" flexShrink={0}>
        {BANNER_LINES.map((line, i) => (
            <Text key={i} color={theme.accent} bold>
                {line}
            </Text>
        ))}
    </Box>
));
HomeBanner.displayName = "HomeBanner";
