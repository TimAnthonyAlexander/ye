import { describe, expect, test } from "bun:test";
import { Box, Text } from "ink";
import { renderFrame } from "../ui/renderFrame.ts";
import { Screen } from "./screen.tsx";

const View = ({ bottom }: { bottom: number }) => (
    <Screen
        rows={6}
        pane={
            <Box flexShrink={0} flexDirection="column">
                {Array.from({ length: 20 }, (_, i) => (
                    <Text key={i}>pane {i + 1}</Text>
                ))}
            </Box>
        }
        footer={null}
    >
        {Array.from({ length: bottom }, (_, i) => (
            <Text key={i}>bottom {i + 1}</Text>
        ))}
    </Screen>
);

const lines = (bottom: number): readonly string[] =>
    renderFrame(<View bottom={bottom} />, 30).split("\n");

describe("Screen", () => {
    test("the hero centres the input between the pane and what sits below it", () => {
        const frame = renderFrame(
            <Screen
                rows={10}
                pane={<Text>mark</Text>}
                footer={<Text>status</Text>}
                hero={{ width: 10, below: <Text>below</Text> }}
            >
                <Text>input</Text>
            </Screen>,
            30,
        ).split("\n");
        expect(frame.map((l) => l.trim())).toEqual([
            "",
            "",
            "",
            "mark",
            "input",
            "below",
            "",
            "",
            "",
            "status",
        ]);
        expect(frame[4]).toBe(`${" ".repeat(10)}input`);
    });

    test("a tall pane is cut to what the bottom leaves, the bottom on the last rows", () => {
        expect(lines(2)).toEqual(["pane 1", "pane 2", "pane 3", "pane 4", "bottom 1", "bottom 2"]);
    });

    test("a bottom taller than the screen keeps its last rows", () => {
        expect(lines(8)).toEqual([
            "bottom 3",
            "bottom 4",
            "bottom 5",
            "bottom 6",
            "bottom 7",
            "bottom 8",
        ]);
    });
});
