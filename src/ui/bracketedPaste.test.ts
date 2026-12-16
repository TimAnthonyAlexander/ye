import { expect, test } from "bun:test";
import { scanPastes } from "./bracketedPaste.ts";

const S = "\x1b[200~";
const E = "\x1b[201~";

test("input without a paste is left to the other rewrites", () => {
    expect(scanPastes("abc")).toEqual({ kind: "none" });
});

test("a complete paste loses its markers", () => {
    expect(scanPastes(`${S}/tmp/a.png${E}`)).toEqual({
        kind: "done",
        output: "/tmp/a.png",
        emptyPastes: 0,
    });
});

test("an empty paste is counted and leaves no text", () => {
    expect(scanPastes(`${S}${E}`)).toEqual({ kind: "done", output: "", emptyPastes: 1 });
});

test("keys around a paste survive", () => {
    expect(scanPastes(`x${S}hi${E}y`)).toEqual({ kind: "done", output: "xhiy", emptyPastes: 0 });
});

test("a paste still missing its end marker waits", () => {
    expect(scanPastes(`${S}half of it`)).toEqual({ kind: "wait" });
});

test("two pastes in one chunk", () => {
    expect(scanPastes(`${S}a${E}${S}${E}`)).toEqual({ kind: "done", output: "a", emptyPastes: 1 });
});
