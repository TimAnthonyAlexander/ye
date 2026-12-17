import { describe, expect, test } from "bun:test";
import { renderFrame } from "../ui/renderFrame.ts";
import { QueuedMessage } from "./message.tsx";

const ANSI = new RegExp("\\u001b\\[[0-9;]*m", "g");

describe("QueuedMessage", () => {
    test("several queued messages read as one message with one hint", () => {
        const lines = renderFrame(
            <QueuedMessage text={"first\nsecond\nthird"} hint="sent at the next step" />,
            60,
        )
            .replace(ANSI, "")
            .split("\n")
            .map((l) => l.trimEnd())
            .filter((l) => l.replace(/[▎\s]/g, "").length > 0);
        expect(lines).toEqual(["▎ first", "▎ second", "▎ third", "▎ sent at the next step"]);
    });
});
