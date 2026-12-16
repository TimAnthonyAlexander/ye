import { describe, expect, test } from "bun:test";
import { chatHeaderText } from "./chatBanner.tsx";

describe("chatHeaderText", () => {
    test("one line: version, provider, model, folder", () => {
        expect(
            chatHeaderText({
                version: "3.9.0",
                providerId: "dario",
                model: "Opus 5.5",
                cwd: "~/ye",
            }),
        ).toBe("YE v3.9.0 · dario · Opus 5.5 · ~/ye");
    });
});
