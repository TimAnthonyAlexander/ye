import { describe, expect, test } from "bun:test";
import type { ChatItem } from "./chat.tsx";
import type { ToolCallEntry, ToolCallStatus } from "./toolCall.tsx";
import {
    blankBefore,
    computeDynamicStart,
    extendCommitted,
    groupItems,
    NO_COMMITTED_UNITS,
    type RenderUnit,
} from "./transcriptLayout.ts";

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
        ["short think folds into the tool after it", [think("k", 5000), tool("1", "Bash")], "T+5s"],
        ["long think keeps its line", [think("k", 12_000), tool("1", "Bash")], "K T"],
        ["think before text keeps its line", [think("k", 5000), text("m")], "K M"],
        ["sub-second think before text is dropped", [think("k", 400), text("m")], "M"],
        [
            "sub-second think before a tool folds silently",
            [think("k", 400), tool("1", "Bash")],
            "T+0.4s",
        ],
        ["trailing sub-second think is dropped", [tool("1", "Bash"), think("k", 0)], "T"],
        ["live think is never folded", [think("k", 0, "live"), tool("1", "Bash")], "K T"],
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
            "a long think splits a run",
            [tool("1", "Read"), think("b", 30_000), tool("2", "Read")],
            "T K T",
        ],
        [
            "a think folded into the call that ends a run stays on that call",
            [tool("1", "Read"), tool("2", "Read"), think("b", 3000), tool("3", "Edit")],
            "R2 T+3s",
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
        ["a single call stays a single line", [tool("1", "Read")], "T"],
        [
            "different routine tools share one run",
            [tool("1", "Read"), tool("2", "Grep"), tool("3", "Bash"), tool("4", "WebFetch")],
            "R4",
        ],
        ["text breaks a run", [tool("1", "Read"), text("m"), tool("2", "Read")], "T M T"],
        ["a notice breaks a run", [tool("1", "Read"), notice("n"), tool("2", "Read")], "T M T"],
        [
            "Edit and Write break a run and keep their lines",
            [
                tool("1", "Read"),
                tool("2", "Read"),
                tool("3", "Edit"),
                tool("4", "Read"),
                tool("5", "Write"),
                tool("6", "Glob"),
                tool("7", "Grep"),
            ],
            "R2 T T T R2",
        ],
        [
            "a failure is never hidden in a count",
            [tool("1", "Read"), tool("2", "Read", "error"), tool("3", "Read")],
            "T T T",
        ],
        [
            "a denied or hook-blocked call breaks a run",
            [
                tool("1", "Read"),
                tool("2", "Bash", "error", { refusal: "denied" }),
                tool("3", "Read"),
                tool("4", "Bash", "error", { refusal: "blocked" }),
            ],
            "T T T T",
        ],
        [
            "a non-zero Bash exit breaks a run",
            [tool("1", "Read"), tool("2", "Bash", "done", { result: exit1 }), tool("3", "Read")],
            "T T T",
        ],
        [
            "a prompted call breaks a run",
            [tool("1", "Read"), tool("2", "Bash", "done", { prompted: true }), tool("3", "Read")],
            "T T T",
        ],
        [
            "Task, AskUserQuestion and TodoWrite break a run",
            [
                tool("1", "Read"),
                tool("2", "Task"),
                tool("3", "Read"),
                tool("4", "AskUserQuestion"),
                tool("5", "Read"),
                tool("6", "TodoWrite"),
                tool("7", "Read"),
                tool("8", "Read"),
            ],
            "T T T T T T R2",
        ],
        ["a running call joins the run", [tool("1", "Read"), tool("2", "Grep", "running")], "R2"],
    ] as const)("%s", (_, items, expected) => {
        expect(shape(groupItems(items, false))).toBe(expected);
    });

    test("verbose draws every call on its own line", () => {
        expect(shape(groupItems([tool("1", "Read"), tool("2", "Read")], true))).toBe("T T");
    });

    test("a run of one keeps the original item and its thought", () => {
        const item = tool("1", "Read");
        const [unit] = groupItems([think("k", 3000), item], false);
        expect(unit).toEqual({ kind: "single", key: "t-1", item, thoughtMs: 3000 });
    });
});

describe("computeDynamicStart", () => {
    test.each([
        ["a done call that cannot join a run commits", [text("u", "user"), tool("1", "Edit")], 2],
        ["running tool stays live", [text("u", "user"), tool("1", "Edit", "running")], 1],
        [
            "an open run stays live as a whole",
            [tool("0", "Edit"), tool("1", "Read"), tool("2", "Bash")],
            1,
        ],
        ["a run ended by text commits", [tool("1", "Read"), tool("2", "Bash"), text("m")], 3],
        [
            "a run ended by a failure commits with it",
            [tool("1", "Read"), tool("2", "Read", "error")],
            2,
        ],
        [
            "trailing think stays live until its follower is known",
            [tool("0", "Edit"), think("k", 3000)],
            1,
        ],
        [
            "a think with a live follower stays with it",
            [tool("0", "Edit"), think("k", 3000), tool("1", "Edit", "running")],
            1,
        ],
        [
            "a think with a committed follower commits with it",
            [think("k", 3000), tool("1", "Edit"), tool("2", "Read")],
            2,
        ],
    ] as const)("%s", (_, items, expected) => {
        expect(computeDynamicStart(items, false)).toBe(expected);
    });

    test("verbose commits finished routine calls and thinks at once", () => {
        const items = [tool("0", "Edit"), tool("1", "Read"), think("k", 3000), tool("2", "Bash")];
        expect(computeDynamicStart(items, true)).toBe(4);
    });

    test("verbose still holds a running call", () => {
        const items = [tool("1", "Read"), tool("2", "Bash", "running")];
        expect(computeDynamicStart(items, true)).toBe(1);
    });
});

describe("blankBefore", () => {
    const units = (items: readonly ChatItem[]) => groupItems(items, false);
    const blanks = (items: readonly ChatItem[]): string => {
        const u = units(items);
        return u.map((unit, i) => (blankBefore(u[i - 1], unit) ? "1" : "0")).join("");
    };

    test.each([
        [
            "consecutive tools get none",
            [tool("1", "Bash"), tool("2", "Write"), tool("3", "Read")],
            "000",
        ],
        [
            "anything after an Edit's diff gets one",
            [tool("1", "Edit"), tool("2", "Bash"), tool("3", "Edit"), think("t", 20_000)],
            "0101",
        ],
        ["text after a tool gets one", [tool("1", "Bash"), text("m")], "01"],
        ["a tool after text gets none (text leaves its own)", [text("m"), tool("1", "Bash")], "00"],
        ["text after a user bubble gets none", [text("u", "user"), text("m")], "00"],
        [
            "a thinking line after a tool gets one; the tool after it none",
            [tool("1", "Bash"), think("k", 20_000), tool("2", "Bash")],
            "010",
        ],
        ["text after a thinking line gets one", [think("k", 20_000), text("m")], "01"],
    ] as const)("%s", (_, items, expected) => {
        expect(blanks(items)).toBe(expected);
    });
});

describe("extendCommitted", () => {
    test("a newly committed Read never merges into a unit already printed", () => {
        const items = [tool("1", "Read"), think("k", 2000), tool("2", "Read")];
        const first = extendCommitted(NO_COMMITTED_UNITS, items, 1, false);
        expect(shape(first.units)).toBe("T");
        const second = extendCommitted(first, items, 3, false);
        expect(shape(second.units)).toBe("T T+2s");
        expect(second.units[0]).toBe(first.units[0]!);
    });

    // Items arrive one at a time and the boundary follows computeDynamicStart,
    // as App drives it. A run reaches scrollback whole, once, after it ended.
    test("a run is committed only once it has ended", () => {
        const stream: ChatItem[][] = [
            [text("u", "user")],
            [text("u", "user"), tool("1", "Read", "running")],
            [text("u", "user"), tool("1", "Read")],
            [text("u", "user"), tool("1", "Read"), think("k", 2000)],
            [text("u", "user"), tool("1", "Read"), think("k", 2000), tool("2", "Grep", "running")],
            [text("u", "user"), tool("1", "Read"), think("k", 2000), tool("2", "Grep")],
            [text("u", "user"), tool("1", "Read"), think("k", 2000), tool("2", "Grep"), text("m")],
        ];
        let committed = NO_COMMITTED_UNITS;
        const printed: string[] = [];
        for (const items of stream) {
            const count = Math.max(committed.count, computeDynamicStart(items, false));
            const next = extendCommitted(committed, items, count, false);
            printed.push(...next.units.slice(committed.units.length).map((u) => shape([u])));
            committed = next;
        }
        expect(printed).toEqual(["M", "R2+2s", "M"]);
    });

    test("an unchanged boundary keeps the same units", () => {
        const items = [tool("1", "Bash")];
        const first = extendCommitted(NO_COMMITTED_UNITS, items, 1, false);
        expect(extendCommitted(first, [...items], 1, false)).toBe(first);
    });

    test("a shrinking boundary or a verbosity flip regroups from scratch", () => {
        const items = [tool("1", "Read"), tool("2", "Read")];
        const expanded = extendCommitted(NO_COMMITTED_UNITS, items, 2, true);
        expect(shape(expanded.units)).toBe("T T");
        expect(shape(extendCommitted(expanded, items, 0, true).units)).toBe("");
        expect(shape(extendCommitted(expanded, items, 2, false).units)).toBe("R2");
    });
});
