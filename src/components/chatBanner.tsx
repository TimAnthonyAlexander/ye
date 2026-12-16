import { Box, Text } from "ink";
import { memo } from "react";

export interface ChatHeaderInfo {
    readonly version: string;
    readonly providerId: string;
    readonly model: string;
    readonly cwd: string;
}

export const chatHeaderText = ({ version, providerId, model, cwd }: ChatHeaderInfo): string =>
    `YE v${version} · ${providerId} · ${model} · ${cwd}`;

// One dim line at the top of a conversation. It is committed to <Static> with
// the first prompt, so it records what the session started on; the status bar
// is the live reading. Like prose, it draws its own blank line below
// (transcriptLayout's endsWithBlank).
export const ChatBanner = memo((info: ChatHeaderInfo) => (
    <Box marginBottom={1}>
        <Text dimColor wrap="truncate-end">
            {chatHeaderText(info)}
        </Text>
    </Box>
));
ChatBanner.displayName = "ChatBanner";
