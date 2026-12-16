import { describe, expect, test } from "bun:test";
import { substituteArgs } from "./argv.ts";

describe("substituteArgs", () => {
    test("S1 $ARGUMENTS is the raw string, $N the shell-quoted positional", () => {
        expect(substituteArgs("Ship $0 to $1 ($ARGUMENTS)", "v1 prod")).toBe(
            "Ship 'v1' to 'prod' (v1 prod)",
        );
    });

    test("S2 $ARGUMENTS[N] is Claude Code's spelling of the same 0-based positional", () => {
        expect(substituteArgs("$ARGUMENTS[0] then $ARGUMENTS[1]", "a b")).toBe("'a' then 'b'");
    });

    test("S3 reaches past the ninth argument either way", () => {
        const args = "a b c d e f g h i j k l m";
        expect(substituteArgs("$ARGUMENTS[10]", args)).toBe("'k'");
        expect(substituteArgs("$12", args)).toBe("'m'");
    });

    test("S4 a missing positional is empty", () => {
        expect(substituteArgs("[$3][$ARGUMENTS[3]]", "a")).toBe("[][]");
    });

    test("S5 text substituted in is never substituted again", () => {
        expect(substituteArgs("Note: $ARGUMENTS", "costs $5 and $ARGUMENTS")).toBe(
            "Note: costs $5 and $ARGUMENTS",
        );
    });
});
