import { Box, Text } from "ink";
import type { SlashCommand } from "../commands/index.ts";
import { theme } from "../ui/theme.ts";

interface SlashPickerProps {
    readonly matches: readonly SlashCommand[];
    readonly activeIndex: number;
    // What was typed after the slash: the prefix every match shares.
    readonly query: string;
}

export const MAX_VISIBLE = 8;
const MAX_NAME_COLUMN = 24;

export const windowStart = (total: number, active: number, max: number): number => {
    if (total <= max) return 0;
    const half = Math.floor(max / 2);
    return Math.min(Math.max(0, active - half), total - max);
};

// Where the scrollbar's thumb sits among `visible` rows, and how many it spans.
export const scrollThumb = (
    total: number,
    start: number,
    visible: number,
): { readonly from: number; readonly size: number } => {
    const size = Math.max(1, Math.round((visible * visible) / total));
    const room = visible - size;
    const from = total <= visible ? 0 : Math.round((start / (total - visible)) * room);
    return { from, size };
};

// The first sentence or clause of a description, without its full stop: a
// label for the list, where the whole text is /help's.
export const shortDescription = (description: string): string => {
    const first = (description.split("\n")[0] ?? "").trim();
    const cut = first.search(/[.:;](\s|$)| — /);
    return (cut === -1 ? first : first.slice(0, cut)).replace(/\.$/, "");
};

// The arguments a command takes, from the first line of its usage.
export const argumentHint = (cmd: SlashCommand): string | null => {
    const first = (cmd.usage?.split("\n")[0] ?? "").trim();
    const prefix = `/${cmd.name}`;
    if (!first.startsWith(prefix)) return null;
    const rest = first.slice(prefix.length).trim();
    return rest.length > 0 ? rest : null;
};

// The part of the name the typed prefix matched, and the rest.
export const nameParts = (name: string, query: string): readonly [string, string] => {
    const matched = name.toLowerCase().startsWith(query.toLowerCase()) ? query.length : 0;
    return [name.slice(0, matched), name.slice(matched)];
};

// Drawn inside the composer panel, above the draft. The current row is a strip
// across the panel's whole width; without a strip colour its name is inverted.
export const SlashPicker = ({ matches, activeIndex, query }: SlashPickerProps) => {
    if (matches.length === 0) return null;

    const safeActive = Math.min(Math.max(activeIndex, 0), matches.length - 1);
    const visible = Math.min(MAX_VISIBLE, matches.length);
    const start = windowStart(matches.length, safeActive, visible);
    const shown = matches.slice(start, start + visible);
    const nameWidth = Math.min(
        MAX_NAME_COLUMN,
        Math.max(...matches.map((cmd) => cmd.name.length + 1)) + 2,
    );
    const scrolls = matches.length > visible;
    const thumb = scrollThumb(matches.length, start, visible);
    const strip = theme.selection;

    return (
        <Box flexDirection="column">
            {shown.map((cmd, i) => {
                const active = start + i === safeActive;
                const [matched, rest] = nameParts(cmd.name, query);
                const hint = active ? argumentHint(cmd) : null;
                const inThumb = i >= thumb.from && i < thumb.from + thumb.size;
                return (
                    <Box
                        key={cmd.name}
                        marginX={-1}
                        paddingLeft={1}
                        paddingRight={scrolls ? 0 : 1}
                        backgroundColor={active ? strip : undefined}
                    >
                        <Box width={nameWidth} flexShrink={0}>
                            <Text
                                wrap="truncate-end"
                                bold={active}
                                inverse={active && strip === undefined}
                            >
                                /<Text color={theme.accent}>{matched}</Text>
                                {rest}
                            </Text>
                        </Box>
                        <Box flexGrow={1} flexShrink={1}>
                            <Text wrap="truncate-end">
                                <Text {...(active ? {} : { color: theme.muted })}>
                                    {shortDescription(cmd.description)}
                                </Text>
                                {hint !== null && <Text color={theme.muted}>{`  ${hint}`}</Text>}
                            </Text>
                        </Box>
                        {scrolls && (
                            <Text
                                {...(inThumb
                                    ? { color: theme.muted }
                                    : strip === undefined
                                      ? { dimColor: true }
                                      : { color: strip })}
                            >
                                {inThumb ? "┃" : "│"}
                            </Text>
                        )}
                    </Box>
                );
            })}
        </Box>
    );
};
