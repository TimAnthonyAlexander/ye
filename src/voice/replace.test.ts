import { describe, expect, test } from "bun:test";
import { applyReplacements, parseReplacements } from "./replace.ts";

const defaults = parseReplacements(undefined);

describe("applyReplacements", () => {
    test("yay in a sentence is the program's name", () => {
        expect(applyReplacements("Ask yay to run the tests.", defaults)).toBe(
            "Ask Ye to run the tests.",
        );
        expect(applyReplacements("Yay, open the config", defaults)).toBe("Ye, open the config");
    });

    test("yay on its own is left alone", () => {
        expect(applyReplacements("Yay!", defaults)).toBe("Yay!");
        expect(applyReplacements(" yay ", defaults)).toBe(" yay ");
    });

    test("only whole words are replaced, and yeah never", () => {
        expect(applyReplacements("yeah the yayness of it", defaults)).toBe(
            "yeah the yayness of it",
        );
    });

    test("configured pairs, several words on the heard side", () => {
        const list = parseReplacements("monster in the heidekreis=Munster im Heidekreis, yay=Ye");
        expect(applyReplacements("weather in Monster in the Heidekreis", list)).toBe(
            "weather in Munster im Heidekreis",
        );
    });

    test("an empty setting replaces nothing, and broken pairs are skipped", () => {
        expect(parseReplacements("")).toEqual([]);
        expect(parseReplacements("nothing here, =x, y=")).toEqual([]);
    });

    test("a $ in the replacement is taken literally", () => {
        expect(applyReplacements("costs dollar now", parseReplacements("dollar=$&"))).toBe(
            "costs $& now",
        );
    });
});
