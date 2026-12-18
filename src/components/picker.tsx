import { Box, Text, useInput } from "ink";
import { useMemo, useRef, useState } from "react";
import { theme } from "../ui/theme.ts";
import { KeyHints, Panel, SelectRow } from "./panel.tsx";

// Visible-window cap. Pickers with more matches scroll within the window;
// "↑ N more" / "↓ N more" hints flag the offscreen items.
const MAX_VISIBLE = 8;

export interface PickerTag {
    readonly text: string;
    readonly tone: "good" | "bad" | "plain";
}

export interface PickerOption {
    readonly id: string;
    readonly label: string;
    readonly description?: string;
    readonly tags?: readonly PickerTag[];
    readonly kind?: "item" | "header";
}

const TAG_COLOR = { good: theme.success, bad: theme.danger, plain: undefined } as const;

export interface PickerPayload {
    readonly title: string;
    readonly options: readonly PickerOption[];
    readonly initialId?: string;
}

interface PickerProps {
    readonly payload: PickerPayload;
    readonly onRespond: (id: string | null) => void;
    // One line a row, the description beside the label in an aligned column,
    // no ids and no filter line until something is typed. The welcome screen.
    readonly compact?: boolean;
    readonly maxVisible?: number;
}

const isSelectable = (opt: PickerOption): boolean => opt.kind !== "header";

// Case-insensitive substring match on label + id + description. Picks are small
// (handful of providers, handful of models), so a true fuzzy matcher would add
// dependency weight without changing the user experience. Headers vanish when
// the user is filtering — they're scoping aids, not matches.
const matches = (query: string, opt: PickerOption): boolean => {
    if (opt.kind === "header") return query.length === 0;
    if (query.length === 0) return true;
    const q = query.toLowerCase();
    const tags = (opt.tags ?? []).map((tag) => tag.text).join(" ");
    const hay = `${opt.label} ${opt.id} ${opt.description ?? ""} ${tags}`.toLowerCase();
    return hay.includes(q);
};

const findNextSelectable = (
    list: readonly PickerOption[],
    from: number,
    direction: 1 | -1,
): number => {
    if (list.length === 0) return 0;
    const len = list.length;
    for (let step = 1; step <= len; step++) {
        const i = (((from + direction * step) % len) + len) % len;
        if (isSelectable(list[i] as PickerOption)) return i;
    }
    return from;
};

// Editing the filter resets the cursor to 0, which is a header once the filter
// is empty again; read as-is, ↑ from there wrapped to the last row.
const cursorIn = (list: readonly PickerOption[], active: number): number => {
    if (list.length === 0) return 0;
    const clamped = Math.min(active, list.length - 1);
    return isSelectable(list[clamped] as PickerOption)
        ? clamped
        : findNextSelectable(list, clamped, 1);
};

const initialActiveIndex = (payload: PickerPayload): number => {
    const opts = payload.options;
    if (opts.length === 0) return 0;
    if (payload.initialId) {
        const idx = opts.findIndex((o) => o.id === payload.initialId);
        if (idx >= 0 && isSelectable(opts[idx] as PickerOption)) return idx;
    }
    // Fall back to the first selectable row.
    for (let i = 0; i < opts.length; i++) {
        if (isSelectable(opts[i] as PickerOption)) return i;
    }
    return 0;
};

export const Picker = ({
    payload,
    onRespond,
    compact = false,
    maxVisible = MAX_VISIBLE,
}: PickerProps) => {
    const [query, setQuery] = useState("");
    const [active, setActive] = useState(() => initialActiveIndex(payload));

    const filtered = useMemo(
        () => payload.options.filter((o) => matches(query.trim(), o)),
        [payload.options, query],
    );

    const safeActive = cursorIn(filtered, active);

    // Sticky scroll window: shifts only when the cursor would otherwise leave
    // it. Storing in a ref (not state) avoids extra renders — refs aren't
    // reactive, but the next render computes a fresh windowStart from the
    // up-to-date safeActive. Mutating during render is fine here since the
    // ref isn't read by anything React tracks.
    const lastWindowStart = useRef(0);
    let windowStart = lastWindowStart.current;
    if (filtered.length <= maxVisible) {
        windowStart = 0;
    } else {
        // A header directly above the cursor scrolls in with it; left out, the
        // first row read "↑ 1 more" and ↑ from it wrapped to the last row.
        let top = safeActive;
        while (top > 0 && !isSelectable(filtered[top - 1] as PickerOption)) top--;
        if (top < windowStart) windowStart = top;
        if (safeActive >= windowStart + maxVisible) {
            windowStart = safeActive - maxVisible + 1;
        }
        windowStart = Math.max(0, Math.min(windowStart, filtered.length - maxVisible));
    }
    lastWindowStart.current = windowStart;
    const windowEnd = Math.min(filtered.length, windowStart + maxVisible);
    const windowed = filtered.slice(windowStart, windowEnd);
    const itemsBefore = windowStart;
    const itemsAfter = filtered.length - windowEnd;

    useInput((input, key) => {
        if (key.escape) {
            onRespond(null);
            return;
        }

        if (key.upArrow) {
            if (filtered.length === 0) return;
            setActive((i) => findNextSelectable(filtered, cursorIn(filtered, i), -1));
            return;
        }
        if (key.downArrow) {
            if (filtered.length === 0) return;
            setActive((i) => findNextSelectable(filtered, cursorIn(filtered, i), 1));
            return;
        }

        if (key.return) {
            const choice = filtered[safeActive];
            if (choice && isSelectable(choice)) onRespond(choice.id);
            return;
        }

        if (key.backspace || key.delete) {
            const next = query.slice(0, -1);
            setQuery(next);
            setActive(next.trim().length === 0 ? initialActiveIndex(payload) : 0);
            return;
        }

        if (
            key.leftArrow ||
            key.rightArrow ||
            key.tab ||
            key.ctrl ||
            key.meta ||
            key.pageUp ||
            key.pageDown
        ) {
            return;
        }

        if (input.length > 0) {
            setQuery((q) => q + input);
            setActive(0);
        }
    });

    if (compact) {
        const labelWidth = Math.max(
            0,
            ...payload.options.filter(isSelectable).map((o) => o.label.length),
        );
        return (
            <Panel bar={theme.accent} raised marginBottom={1}>
                <Text bold>{payload.title}</Text>
                {query.length > 0 && (
                    <Box marginTop={1}>
                        <Text>
                            {query}
                            <Text inverse> </Text>
                        </Text>
                    </Box>
                )}
                <Box marginTop={1} flexDirection="column">
                    {filtered.length === 0 && <Text dimColor>no matches</Text>}
                    {itemsBefore > 0 && <Text dimColor>{`  ↑ ${itemsBefore} more`}</Text>}
                    {windowed.map((opt, idxInWindow) => {
                        if (opt.kind === "header") {
                            return (
                                <Box key={opt.id} marginTop={idxInWindow === 0 ? 0 : 1}>
                                    <Text dimColor>{`  ${opt.label}`}</Text>
                                </Box>
                            );
                        }
                        const isActive = windowStart + idxInWindow === safeActive;
                        return (
                            <SelectRow key={opt.id} active={isActive}>
                                <Text wrap="truncate-end">
                                    <Text bold={isActive}>{opt.label.padEnd(labelWidth)}</Text>
                                    {opt.description && (
                                        <Text dimColor>{`   ${opt.description}`}</Text>
                                    )}
                                </Text>
                            </SelectRow>
                        );
                    })}
                    {itemsAfter > 0 && <Text dimColor>{`  ↓ ${itemsAfter} more`}</Text>}
                </Box>
                <Box marginTop={1}>
                    <KeyHints
                        hints={[
                            ["↑↓", "move"],
                            ["enter", "choose"],
                            ["esc", "back"],
                        ]}
                    />
                </Box>
            </Panel>
        );
    }

    return (
        <Panel bar={theme.accent} raised marginBottom={1}>
            <Text bold>{payload.title}</Text>
            <Box marginTop={1} marginBottom={1}>
                {query.length > 0 ? (
                    <Text>
                        {query}
                        <Text inverse> </Text>
                    </Text>
                ) : (
                    <Text>
                        <Text inverse> </Text>
                        <Text dimColor> type to filter</Text>
                    </Text>
                )}
            </Box>
            {filtered.length === 0 ? (
                <Text dimColor>no matches</Text>
            ) : (
                <>
                    {itemsBefore > 0 && <Text dimColor>{`  ↑ ${itemsBefore} more`}</Text>}
                    {windowed.map((opt, idxInWindow) => {
                        if (opt.kind === "header") {
                            return (
                                <Text key={opt.id} dimColor bold>
                                    {opt.label}
                                </Text>
                            );
                        }
                        const isActive = windowStart + idxInWindow === safeActive;
                        return (
                            <SelectRow key={opt.id} active={isActive}>
                                <Text wrap="truncate">
                                    <Text bold={isActive}>{opt.label}</Text>
                                    {opt.label !== opt.id && <Text dimColor>{`  ${opt.id}`}</Text>}
                                    {opt.id === payload.initialId && (
                                        <Text color={theme.accent}>{"  current"}</Text>
                                    )}
                                </Text>
                                {opt.description && <Text dimColor>{opt.description}</Text>}
                                {opt.tags && opt.tags.length > 0 && (
                                    <Text wrap="wrap">
                                        {opt.tags.map((tag, i) => (
                                            <Text
                                                key={tag.text}
                                                color={TAG_COLOR[tag.tone]}
                                                dimColor={tag.tone === "plain"}
                                            >
                                                {`${i > 0 ? " " : ""}[${tag.text.replaceAll(" ", "\u00a0")}]`}
                                            </Text>
                                        ))}
                                    </Text>
                                )}
                            </SelectRow>
                        );
                    })}
                    {itemsAfter > 0 && <Text dimColor>{`  ↓ ${itemsAfter} more`}</Text>}
                </>
            )}
            <Box marginTop={1}>
                <KeyHints
                    hints={[
                        ["↑↓", "move"],
                        ["enter", "select"],
                        ["esc", "cancel"],
                    ]}
                />
            </Box>
        </Panel>
    );
};
