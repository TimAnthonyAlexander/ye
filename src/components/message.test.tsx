import { describe, expect, test } from "bun:test";
import { renderFrame } from "../ui/renderFrame.ts";
import { rainbow } from "../ui/theme.ts";
import { MessageView, QueuedMessage } from "./message.tsx";
import { letterStyle } from "./ultrathinkText.tsx";

const ANSI = new RegExp("\\u001b\\[[0-9;]*m", "g");

const visible = (frame: string): readonly string[] =>
    frame
        .replace(ANSI, "")
        .split("\n")
        .map((l) => l.trimEnd())
        .filter((l) => l.replace(/[▎\s]/g, "").length > 0);

describe("ultrathink in sent and queued messages", () => {
    test("the keyword's letters split into runs without changing the text", () => {
        const sent = renderFrame(
            <MessageView message={{ role: "user", content: "please ultrathink\nthis one" }} />,
            60,
        );
        expect(visible(sent)).toEqual(["▎ please ultrathink", "▎ this one"]);
        const queued = renderFrame(<QueuedMessage text="ultrathink it" hint="next step" />, 60);
        expect(visible(queued)).toEqual(["▎ ultrathink it", "▎ next step"]);
    });

    test("each letter takes the next rainbow colour; plain text takes none", () => {
        expect(letterStyle(null)).toEqual({});
        if (rainbow.length === 0) {
            expect(letterStyle(0)).toEqual({ bold: true });
            return;
        }
        expect(letterStyle(0)).toEqual({ color: rainbow[0]! });
        expect(letterStyle(rainbow.length)).toEqual({ color: rainbow[0]! });
    });
});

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
