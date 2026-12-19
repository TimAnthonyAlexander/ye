import { describe, expect, test } from "bun:test";
import { applyMatches, findMatches, missHint } from "./match.ts";

const edit = (source: string, oldString: string, newString: string, all = false) => {
    const r = findMatches(source, oldString, newString);
    const chosen = all ? r.matches : r.matches.slice(0, 1);
    return {
        tier: r.tier,
        count: r.matches.length,
        out: applyMatches(source, chosen, r.replacementFor),
    };
};

describe("findMatches", () => {
    test("an exact match wins and is replaced verbatim", () => {
        const r = edit("a = 1;\nb = 2;\n", "b = 2;", "b = 3;");
        expect(r.tier).toBe("exact");
        expect(r.out).toBe("a = 1;\nb = 3;\n");
    });

    test("LF old_string matches a CRLF file and the replacement stays CRLF", () => {
        const source = "one\r\ntwo\r\nthree\r\n";
        const r = edit(source, "one\ntwo\n", "one\nTWO\nextra\n");
        expect(r.tier).toBe("line-endings");
        expect(r.out).toBe("one\r\nTWO\r\nextra\r\nthree\r\n");
    });

    test("a single-line edit in a CRLF file leaves every ending alone", () => {
        const r = edit("one\r\ntwo\r\n", "two", "2");
        expect(r.tier).toBe("exact");
        expect(r.out).toBe("one\r\n2\r\n");
    });

    test("offsets map back correctly far into a CRLF file", () => {
        const source = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\r\n") + "\r\n";
        const r = edit(source, "line 40\nline 41", "forty\nforty-one");
        expect(r.out).toContain("line 39\r\nforty\r\nforty-one\r\nline 42\r\n");
        expect(r.out.split("\r\n").length).toBe(source.split("\r\n").length);
    });

    test("straight quotes and hyphens match their typographic forms", () => {
        const source = "say \u201chello\u201d \u2014 it\u2019s fine\n";
        const r = edit(source, 'say "hello" - it\'s fine', "say hi");
        expect(r.tier).toBe("unicode");
        expect(r.out).toBe("say hi\n");
    });

    test("a replacement keeps the curly quotes of the text it replaces", () => {
        const source = "<p>\u201cHello,\u201d she said. It\u2019s \u2018fine\u2019.</p>\n";
        const r = edit(
            source,
            "<p>\"Hello,\" she said. It's 'fine'.</p>",
            "<p>\"Hi,\" she said. It's 'great' (really).</p>",
        );
        expect(r.tier).toBe("unicode");
        expect(r.out).toBe(
            "<p>\u201cHi,\u201d she said. It\u2019s \u2018great\u2019 (really).</p>\n",
        );
    });

    test("straight quotes stay straight where the matched text also has straight ones", () => {
        const source = "const s = '\u2018quoted\u2019';\n";
        const r = edit(source, "const s = ''quoted'';", "const t = ''quoted'';");
        expect(r.tier).toBe("unicode");
        expect(r.out).toBe("const t = ''quoted'';\n");
    });

    test("an exact match leaves new_string's quotes alone", () => {
        const r = edit("say \u201chi\u201d\nx\n", "x", '"y"');
        expect(r.tier).toBe("exact");
        expect(r.out).toBe('say \u201chi\u201d\n"y"\n');
    });

    test("a no-break space matches a plain one", () => {
        const r = edit("price:\u00a010\n", "price: 10", "price: 12");
        expect(r.tier).toBe("unicode");
        expect(r.out).toBe("price: 12\n");
    });

    test("trailing whitespace in the file or in old_string is ignored per line", () => {
        const source = "if (x) {   \n    run();\t\n}\nrest\n";
        const r = edit(source, "if (x) {\n    run();\n}", "if (x) run();");
        expect(r.tier).toBe("trailing-whitespace");
        expect(r.out).toBe("if (x) run();\nrest\n");
    });

    test("the trailing-whitespace tier keeps the final newline unless old_string had one", () => {
        expect(edit("a  \nb\n", "a\n", "A\n").out).toBe("A\nb\n");
        const r = edit("a  \nb  \nc\n", "a\nb", "AB");
        expect(r.tier).toBe("trailing-whitespace");
        expect(r.out).toBe("AB\nc\n");
    });

    test("leading indentation is never ignored", () => {
        expect(findMatches("    a();\n    b();\n", "  a();\n b();", "x").matches.length).toBe(0);
    });

    test("replace_all across a fuzzy tier replaces each match", () => {
        const r = edit("a \u2013 b\na \u2013 b\n", "a - b", "x", true);
        expect(r.count).toBe(2);
        expect(r.out).toBe("x\nx\n");
    });

    test("an edit that only changes \\r gets no forgiving tier", () => {
        const r = findMatches("a\r\nb\r\n", "a\nb\n", "a\r\nb\r\n");
        expect(r.matches.length).toBe(0);
        const ok = edit("a\r\nb\r\n", "a\r\nb\r\n", "a\nb\n");
        expect(ok.out).toBe("a\nb\n");
    });

    test("nothing similar is still no match", () => {
        expect(findMatches("alpha\nbeta\n", "gamma", "x").matches.length).toBe(0);
    });
});

describe("missHint", () => {
    test("says the edit may already be applied when new_string is present", () => {
        const source = "function total(items) {\n    return items.length;\n}\n";
        const hint = missHint(
            source,
            "function count(items) {",
            "function total(items) {\n    return items.length;",
        );
        expect(hint).toContain("may already be applied");
    });

    test("shows the closest lines, numbered like Read", () => {
        const source = [
            "import x from 'x';",
            "",
            "export function load(path) {",
            "    const data = read(path);",
            "    return parse(data);",
            "}",
        ].join("\n");
        const hint = missHint(
            source,
            "export function load(path) {\n    const data = readFile(path);\n    return parse(data);\n}",
            "z",
        );
        expect(hint).toContain("The closest lines in the file:");
        expect(hint).toContain("\n3\texport function load(path) {");
        expect(hint).toContain("\n6\t}");
        expect(hint).not.toContain("import x");
    });

    test("whitespace differences inside lines still vote", () => {
        const hint = missHint("a(1,2)\nfoo( bar )\n", "foo(  bar  )", "z");
        expect(hint).toContain("\n2\tfoo( bar )");
    });

    test("no hint when under half of old_string's lines are found", () => {
        const hint = missHint("one\ntwo\n", "one\nthree\nfour\nfive", "z");
        expect(hint).toBeNull();
    });
});
