import { describe, expect, test } from "bun:test";
import { parseSpoken, plainSpoken } from "./spokenReply.ts";

describe("parseSpoken", () => {
    test("language code on the first line, sentences after", () => {
        expect(parseSpoken("de\nIch habe den Fehler gefunden.\nAlle Tests laufen.")).toEqual({
            lang: "de",
            text: "Ich habe den Fehler gefunden. Alle Tests laufen.",
        });
    });

    test("anything else is not an answer", () => {
        expect(parseSpoken("I fixed it.")).toBeNull();
        expect(parseSpoken("en\n")).toBeNull();
    });
});

describe("plainSpoken", () => {
    test("drops code, tables, markdown and links", () => {
        const reply = [
            "Fixed **the parser** in `src/parse.ts`.",
            "",
            "```ts",
            "const x = 1;",
            "```",
            "| a | b |",
            "See https://example.com for more.",
        ].join("\n");
        expect(plainSpoken(reply)).toEqual({
            lang: "en",
            text: "Fixed the parser in . See for more.",
        });
    });

    test("a long reply is cut at a sentence end", () => {
        const reply = `${"This is a sentence. ".repeat(40)}`;
        const { text } = plainSpoken(reply);
        expect(text.length).toBeLessThanOrEqual(400);
        expect(text.endsWith(".")).toBe(true);
    });
});
