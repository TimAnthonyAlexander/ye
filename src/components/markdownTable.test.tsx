import { describe, expect, test } from "bun:test";
import { renderFrame } from "../ui/renderFrame.ts";
import { cellWidth } from "../ui/textWidth.ts";
import { AssistantLine } from "./message.tsx";

const MD = [
    "Where it stands:",
    "| Phase | What | State |",
    "|---|---|---|",
    "| 1 | Tola's side: computers, connecting, daemon API, the Computers tab | Done, **not committed** |",
    "| 2 | The daemon: MCP client, `connect`, LaunchAgent | Not started |",
    "| - | Windows | Dropped |",
].join("\n");

describe("AssistantLine with a table", () => {
    for (const cols of [120, 50]) {
        test(`draws a table that fits ${cols} columns`, () => {
            const frame = renderFrame(<AssistantLine content={MD} />, cols);
            const lines = frame.split("\n").filter((l) => l.length > 0);
            if (process.env.SHOW_FRAME) console.log(frame);
            expect(lines[0]).toBe("  Where it stands:");
            expect(lines.some((l) => /Phase {3}What/.test(l))).toBe(true);
            expect(frame.includes("|---")).toBe(false);
            expect(lines.every((l) => cellWidth(l) <= cols)).toBe(true);
        });
    }

    test("a reply without a table renders as before", () => {
        const frame = renderFrame(<AssistantLine content="plain **bold** text" />, 80);
        expect(frame.trimEnd()).toBe("  plain bold text");
    });
});
