import { describe, expect, test } from "bun:test";
import { render, Static, Text } from "ink";
import { EventEmitter } from "node:events";
import { LiveRegion } from "./liveRegion.tsx";

class FakeStdout extends EventEmitter {
    readonly isTTY = false;
    readonly columns = 40;
    frame = "";
    write(chunk: string): boolean {
        this.frame = chunk;
        return true;
    }
}

const View = ({ lines }: { lines: number }) => (
    <LiveRegion maxRows={5}>
        <Static items={["scrollback 1", "scrollback 2"]}>
            {(line) => <Text key={line}>{line}</Text>}
        </Static>
        {Array.from({ length: lines }, (_, i) => (
            <Text key={i}>line {i + 1}</Text>
        ))}
        <Text>input</Text>
    </LiveRegion>
);

// Debug mode writes <Static> plus the live frame on every commit, so the last
// write shows both. The region mounts short, as App's does, because the cap
// reaches the Yoga node only once the box exists.
const frameAfter = (lines: number): readonly string[] => {
    const stdout = new FakeStdout();
    const instance = render(<View lines={1} />, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
    });
    instance.rerender(<View lines={lines} />);
    const frame = stdout.frame;
    instance.unmount();
    instance.cleanup();
    return frame.split("\n");
};

describe("LiveRegion", () => {
    test("a frame that fits is drawn whole", () => {
        expect(frameAfter(3)).toEqual([
            "scrollback 1",
            "scrollback 2",
            "line 1",
            "line 2",
            "line 3",
            "input",
        ]);
    });

    test("a taller frame keeps its bottom rows and leaves scrollback alone", () => {
        expect(frameAfter(12)).toEqual([
            "scrollback 1",
            "scrollback 2",
            "line 9",
            "line 10",
            "line 11",
            "line 12",
            "input",
        ]);
    });
});
