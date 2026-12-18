import { describe, expect, test } from "bun:test";
import {
    aliasCandidates,
    aliasMessages,
    aliasText,
    mergeAliases,
    parseKept,
} from "./wakeAliases.ts";

describe("aliasText", () => {
    test("drops punctuation so a comma cannot split the setting", () => {
        expect(aliasText("Hey, K lijker.")).toBe("Hey K lijker");
        expect(aliasText("  Headlinker! ")).toBe("Headlinker");
    });
});

describe("aliasCandidates", () => {
    test("each spelling once, without the ones already kept", () => {
        expect(
            aliasCandidates(
                ["Hey Kleinker.", "Hi Clanker.", "Hey Kleinker.", "hey kleinker", "Ek linker."],
                "Ek linker",
            ),
        ).toEqual(["Hey Kleinker", "Hi Clanker"]);
    });
});

describe("parseKept", () => {
    const candidates = ["Hey Kleinker", "Hey Kla", "I clean her"];

    test("takes the numbers the model kept", () => {
        expect(parseKept('{"keep": [1]}', candidates)).toEqual(["Hey Kleinker"]);
        expect(parseKept('Here you go:\n```json\n{"keep":[3,1,1,9]}\n```', candidates)).toEqual([
            "Hey Kleinker",
            "I clean her",
        ]);
        expect(parseKept('{"keep": []}', candidates)).toEqual([]);
    });

    test("anything else is not an answer", () => {
        expect(parseKept("I would keep the first one.", candidates)).toBeNull();
        expect(parseKept('{"keep": "1"}', candidates)).toBeNull();
        expect(parseKept("{not json}", candidates)).toBeNull();
    });
});

test("aliasMessages numbers the transcripts under the wake phrase", () => {
    const [, user] = aliasMessages("hey clanker", ["Hey Kleinker", "Ek linker"]);
    expect(user?.content).toBe(
        'Wake phrase: "hey clanker"\nTranscripts:\n1. Hey Kleinker\n2. Ek linker',
    );
});

test("mergeAliases adds new spellings after the old ones, once each", () => {
    expect(mergeAliases("Hey Kleinker, Ek linker", ["ek  Linker", "Headlinker"])).toBe(
        "Hey Kleinker, Ek linker, Headlinker",
    );
    expect(mergeAliases(undefined, ["Hey Kleinker"])).toBe("Hey Kleinker");
});
