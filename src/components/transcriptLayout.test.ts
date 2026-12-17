import { describe, expect, test } from "bun:test";
import type { ChatItem } from "./chat.tsx";
import type { ToolCallEntry, ToolCallStatus } from "./toolCall.tsx";
import { blankBefore, groupItems, type RenderUnit } from "./transcriptLayout.ts";

const tool = (
    id: string,
    name: string,
    status: ToolCallStatus = "done",
    extra: Partial<ToolCallEntry> = {},
): ChatItem => ({
    kind: "toolCall",
    entry: { id, name, args: {}, status, ...extra },
});
const notice = (id: string): ChatItem => ({ kind: "system", id, content: "↻ retry" });
const think = (id: string, elapsedMs: number, status: "live" | "done" = "done"): ChatItem => ({
    kind: "thinking",
    id,
    content: "reasoning",
    status,
    startedAt: 0,
    elapsedMs,
});
const text = (id: string, role: "user" | "assistant" = "assistant"): ChatItem => ({
    kind: "message",
    id,
    role,
    content: "hi",
});

// One letter per unit: T tool, R run of n, K thinking, M message or notice; a
// folded thought shows as +Ns.
const shape = (units: readonly RenderUnit[]): string =>
    units
        .map((u) => {
            if (u.kind === "run") {
                const t = u.thoughtMs > 0 ? `+${u.thoughtMs / 1000}s` : "";
                return `R${u.entries.length}${t}`;
            }
            const t = u.thoughtMs !== undefined ? `+${u.thoughtMs / 1000}s` : "";
            const k = u.item.kind === "toolCall" ? "T" : u.item.kind === "thinking" ? "K" : "M";
            return `${k}${t}`;
        })
        .join(" ");

describe("groupItems — thinking", () => {
    test.each([
        [
            "short think folds into the tool after it",
            [think("k", 5000), tool("1", "Bash")],
            "R1+5s",
        ],
        ["long think folds too", [think("k", 12_000), tool("1", "Bash")], "R1+12s"],
        ["think before text keeps its line", [think("k", 5000), text("m")], "K M"],
        [
            "think after text keeps its line",
            [text("u", "user"), think("k", 5000), text("m")],
            "M K M",
        ],
        [
            "think between a run and text folds back into the run",
            [tool("1", "Read"), tool("2", "Edit"), think("k", 2000), text("m")],
            "R2+2s M",
        ],
        [
            "think after a single call folds back into it",
            [tool("1", "Read"), think("k", 2000), text("m")],
            "R1+2s M",
        ],
        [
            "think after a call with nothing after it yet folds back",
            [tool("1", "Read"), tool("2", "Read"), think("k", 2000)],
            "R2+2s",
        ],
        [
            "folding back adds to the thought already on the call",
            [think("a", 3000), tool("1", "Read"), think("b", 2000), text("m")],
            "R1+5s M",
        ],
        ["sub-second think before text is dropped", [think("k", 400), text("m")], "M"],
        [
            "sub-second think before a tool folds silently",
            [think("k", 400), tool("1", "Bash")],
            "R1+0.4s",
        ],
        ["trailing sub-second think is dropped", [tool("1", "Bash"), think("k", 0)], "R1"],
        ["live think is never folded", [think("k", 0, "live"), tool("1", "Bash")], "K R1"],
        [
            "folded thinks are summed over the run",
            [
                think("a", 2000),
                tool("1", "Read"),
                think("b", 3000),
                tool("2", "Grep"),
                think("c", 4000),
                tool("3", "Bash"),
            ],
            "R3+9s",
        ],
        [
            "a long think does not split a run",
            [tool("1", "Read"), think("b", 30_000), tool("2", "Read")],
            "R2+30s",
        ],
        [
            "a think folded into a call joins the run's sum",
            [tool("1", "Read"), tool("2", "Read"), think("b", 3000), tool("3", "Edit")],
            "R3+3s",
        ],
    ] as const)("%s", (_, items, expected) => {
        expect(shape(groupItems(items, false))).toBe(expected);
    });

    test("verbose draws every think on its own line", () => {
        const items = [think("a", 400), tool("1", "Bash"), think("b", 5000), tool("2", "Bash")];
        expect(shape(groupItems(items, true))).toBe("K T K T");
    });
});

describe("groupItems — run boundaries", () => {
    const exit1 = { ok: true, value: '<bash exit_code="1" duration_ms="3">\n</bash>' } as const;
    test.each([
        ["a single call is a run of one", [tool("1", "Read")], "R1"],
        [
            "different routine tools share one run",
            [tool("1", "Read"), tool("2", "Grep"), tool("3", "Bash"), tool("4", "WebFetch")],
            "R4",
        ],
        ["text breaks a run", [tool("1", "Read"), text("m"), tool("2", "Read")], "R1 M R1"],
        ["a notice breaks a run", [tool("1", "Read"), notice("n"), tool("2", "Read")], "R1 M R1"],
        [
            "every kind of call joins the run",
            [
                tool("1", "Read"),
                tool("2", "Edit"),
                tool("3", "Write"),
                tool("4", "Task"),
                tool("5", "AskUserQuestion"),
                tool("6", "TodoWrite"),
                tool("7", "mcp__tola__update_task"),
                tool("8", "Bash", "done", { prompted: true }),
            ],
            "R8",
        ],
        [
            "a failure joins the run once something follows it",
            [
                tool("1", "Read"),
                tool("2", "Read", "error"),
                tool("3", "Bash", "error", { refusal: "denied" }),
                tool("4", "Bash", "done", { result: exit1 }),
                tool("5", "Read"),
            ],
            "R5",
        ],
        [
            "the newest call keeps its own line while it failed",
            [tool("1", "Read"), tool("2", "Read"), tool("3", "Edit", "error")],
            "R2 T",
        ],
        [
            "a non-zero Bash exit counts as failed while it is the newest",
            [tool("1", "Read"), tool("2", "Bash", "done", { result: exit1 })],
            "R1 T",
        ],
        ["a running call joins the run", [tool("1", "Read"), tool("2", "Grep", "running")], "R2"],
    ] as const)("%s", (_, items, expected) => {
        expect(shape(groupItems(items, false))).toBe(expected);
    });

    test("verbose draws every call on its own line", () => {
        expect(shape(groupItems([tool("1", "Read"), tool("2", "Read")], true))).toBe("T T");
    });

    test("a run of one is a run and keeps its thought", () => {
        const item = tool("1", "Read");
        const [unit] = groupItems([think("k", 3000), item], false);
        expect(unit).toEqual({
            kind: "run",
            key: "r-1",
            entries: [{ id: "1", name: "Read", args: {}, status: "done" }],
            thoughtMs: 3000,
        });
    });
});

describe("blankBefore", () => {
    const blanks = (items: readonly ChatItem[], verbose = false): string => {
        const u = groupItems(items, verbose);
        return u.map((unit, i) => (blankBefore(u[i - 1], unit, verbose) ? "1" : "0")).join("");
    };

    test("consecutive tools get none in verbose", () => {
        expect(blanks([tool("1", "Bash"), tool("2", "Write"), tool("3", "Read")], true)).toBe(
            "000",
        );
    });

    test("in verbose anything after an Edit's diff gets one", () => {
        expect(
            blanks(
                [tool("1", "Edit"), tool("2", "Bash"), tool("3", "Edit"), think("t", 20_000)],
                true,
            ),
        ).toBe("0101");
    });

    test("collapsed, an Edit draws no diff and gets no gap after it", () => {
        const [edit, bash] = groupItems([tool("1", "Edit"), tool("2", "Bash")], true);
        expect(blankBefore(edit, bash!, false)).toBe(false);
    });

    test.each([
        ["text after a tool gets one", [tool("1", "Bash"), text("m")], "01"],
        ["a tool after text gets none (text leaves its own)", [text("m"), tool("1", "Bash")], "00"],
        ["text after a user bubble gets none", [text("u", "user"), text("m")], "00"],
        [
            "a live thinking line after a tool gets one",
            [tool("1", "Bash"), think("k", 0, "live")],
            "01",
        ],
        [
            "a folded-back think leaves no line",
            [tool("1", "Bash"), think("k", 20_000), text("m")],
            "01",
        ],
        ["text after a thinking line gets one", [think("k", 20_000), text("m")], "01"],
    ] as const)("%s", (_, items, expected) => {
        expect(blanks(items)).toBe(expected);
    });
});
