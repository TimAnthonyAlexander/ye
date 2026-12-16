import { describe, expect, test } from "bun:test";
import { diffLinePair, pairRuns, tokenize, type DiffSpan } from "./wordDiff.ts";

const marked = (spans: readonly DiffSpan[] | undefined): string =>
    (spans ?? []).map((s) => (s.changed ? `[${s.text}]` : s.text)).join("");

describe("tokenize", () => {
    test.each([
        ["const fooBar = 42;", ["const", " ", "fooBar", " ", "=", " ", "42", ";"]],
        ["a.b(c)", ["a", ".", "b", "(", "c", ")"]],
        ["  x\t", ["  ", "x", "\t"]],
        ["$el _x1", ["$el", " ", "_x1"]],
        ["größe=3", ["größe", "=", "3"]],
        ["", []],
    ] as const)("%j", (line, tokens) => {
        expect(tokenize(line)).toEqual([...tokens]);
    });

    test("tokens always rebuild the line", () => {
        const line = "  if (a !== b) return `x${y}`; // ok";
        expect(tokenize(line).join("")).toBe(line);
    });
});

describe("diffLinePair", () => {
    test.each([
        ["const a = 1;", "const a = 2;", "const a = [1];", "const a = [2];"],
        ["foo(bar, baz)", "foo(bar, qux, baz)", "foo(bar, baz)", "foo(bar, [qux, ]baz)"],
        ["return x;", "return x;", "return x;", "return x;"],
        ["    let a = b;", "let a = b;", "[    ]let a = b;", "let a = b;"],
        [
            "one two three four",
            "one TWO THREE four",
            "one [two three] four",
            "one [TWO THREE] four",
        ],
    ] as const)("%j → %j", (oldLine, newLine, del, add) => {
        const out = diffLinePair(oldLine, newLine);
        expect(out).not.toBeNull();
        expect(marked(out?.del)).toBe(del);
        expect(marked(out?.add)).toBe(add);
    });

    test.each([
        ["import { a } from 'x';", "export default function main() {}"],
        ["x", "y"],
        ["alpha beta gamma", "delta epsilon zeta"],
    ] as const)("a rewrite stays whole-line: %j → %j", (oldLine, newLine) => {
        expect(diffLinePair(oldLine, newLine)).toBeNull();
    });

    test("indentation alone does not make lines similar", () => {
        expect(diffLinePair("        foo", "        bar")).toBeNull();
    });

    test("similarity is reported", () => {
        expect(diffLinePair("a b c d", "a b c e")?.similarity).toBeCloseTo(0.75);
    });

    test("very long lines are left whole", () => {
        const long = Array.from({ length: 500 }, (_, i) => `t${i}`).join(" ");
        expect(diffLinePair(long, `${long} x`)).toBeNull();
    });
});

describe("pairRuns", () => {
    const pairs = (dels: readonly string[], adds: readonly string[]) =>
        pairRuns(dels, adds).map((p) => [p.del, p.add]);

    test("equal runs pair by position", () => {
        expect(pairs(["let a = 1;", "let b = 2;"], ["let a = 10;", "let b = 20;"])).toEqual([
            [0, 0],
            [1, 1],
        ]);
    });

    test("equal runs leave a dissimilar pair unpaired", () => {
        expect(pairs(["let a = 1;", "xyz"], ["let a = 10;", "completely other"])).toEqual([[0, 0]]);
    });

    test("an inserted line does not shift the pairing", () => {
        expect(
            pairs(
                ["const first = 1;", "const second = 2;"],
                ["const first = 1n;", "// new comment here", "const second = 2n;"],
            ),
        ).toEqual([
            [0, 0],
            [1, 2],
        ]);
    });

    test("a removed line in the middle pairs around it", () => {
        expect(
            pairs(["call(a, b)", "dropped();", "other(c)"], ["call(a, b, c)", "other(c, d)"]),
        ).toEqual([
            [0, 0],
            [2, 1],
        ]);
    });

    test("empty sides pair nothing", () => {
        expect(pairs([], ["a"])).toEqual([]);
        expect(pairs(["a"], [])).toEqual([]);
    });
});
