import { describe, expect, test } from "bun:test";
import { formatStatus, statusMessage } from "./programStatus.ts";

const decode = (seq: string): Record<string, string> => {
    expect(seq.startsWith("\x1b]7501;")).toBe(true);
    expect(seq.endsWith("\x1b\\")).toBe(true);
    const body = seq.slice("\x1b]7501;".length, -2);
    return Object.fromEntries(body.split(":").map((p) => p.split("=", 2) as [string, string]));
};

describe("formatStatus", () => {
    test("working with a message", () => {
        const pairs = decode(formatStatus({ state: "working", msg: "Reading src/app.tsx" }));
        expect(pairs.state).toBe("working");
        expect(pairs.app).toBe("ye");
        expect(Buffer.from(pairs.msg!, "base64").toString("utf8")).toBe("Reading src/app.tsx");
    });

    test("kind only on blocked", () => {
        expect(decode(formatStatus({ state: "blocked", kind: "permission" })).kind).toBe(
            "permission",
        );
        expect(decode(formatStatus({ state: "working", kind: "permission" })).kind).toBeUndefined();
    });

    test("no msg pair when the message is empty", () => {
        expect(decode(formatStatus({ state: "done", msg: " \n " })).msg).toBeUndefined();
    });

    test("value stays inside the protocol's character set", () => {
        const seq = formatStatus({ state: "done", msg: "ü: ; = 日本語 🙂" });
        const body = seq.slice("\x1b]7501;".length, -2);
        for (const pair of body.split(":")) {
            expect(pair).toMatch(/^[a-z]+=[A-Za-z0-9_.,+/=-]*$/);
        }
    });
});

describe("statusMessage", () => {
    test("folds newlines and strips control and bidi characters", () => {
        expect(statusMessage("a\nb\tc\x1b[31m‮d")).toBe("a b c[31md");
    });

    test("caps the length", () => {
        expect(statusMessage("x".repeat(500)).length).toBe(200);
    });
});
