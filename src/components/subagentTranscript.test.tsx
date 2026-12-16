import { describe, expect, test } from "bun:test";
import { renderFrame } from "../ui/renderFrame.ts";
import { type ChatItem, RenderUnitView } from "./chat.tsx";
import { estimateUnitHeight, SubagentTranscript } from "./subagentTranscript.tsx";
import { groupItems } from "./transcriptLayout.ts";

const ANSI = new RegExp("\\u001b\\[[0-9;]*m", "g");

const read = (id: string, path: string): ChatItem => ({
    kind: "toolCall",
    entry: { id, name: "Read", args: { path }, status: "done" },
});

describe("SubagentTranscript", () => {
    test("groups an agent's routine calls the way the main chat does", () => {
        const items: ChatItem[] = [
            read("1", "/x/a.ts"),
            read("2", "/x/b.ts"),
            read("3", "/x/c.ts"),
            { kind: "message", id: "m", role: "assistant", content: "found it" },
        ];
        const lines = renderFrame(
            <SubagentTranscript
                title="explore · a1"
                status="running"
                items={items}
                queued={[]}
                rejected={[]}
                onSend={() => ""}
                listRows={2}
                planRows={0}
                composerDisabled={true}
                verbose={false}
            />,
            80,
        )
            .replace(ANSI, "")
            .split("\n")
            .map((l) => l.trimEnd());
        expect(lines.slice(0, 4)).toEqual([
            "explore · a1 · running",
            "✓ Read 3 files · ctrl+o",
            "",
            "● found it",
        ]);
    });
});

describe("estimateUnitHeight", () => {
    const edit = (id: string): ChatItem => ({
        kind: "toolCall",
        entry: {
            id,
            name: "Edit",
            args: {
                path: "/x/a.ts",
                old_string: Array.from({ length: 12 }, (_, i) => `old ${i}`).join("\n"),
                new_string: Array.from({ length: 12 }, (_, i) => `new ${i}`).join("\n"),
            },
            status: "done",
            result: { ok: true, value: '<edit replacements="1" line="1">' },
        },
    });
    const bash = (id: string): ChatItem => ({
        kind: "toolCall",
        entry: {
            id,
            name: "Bash",
            args: { command: "make" },
            status: "running",
            progress: ["compiling a", "compiling b", "linking"],
        },
    });

    test.each([false, true])("matches the rows RenderUnitView draws (verbose %p)", (verbose) => {
        const items: ChatItem[] = [
            { kind: "message", id: "m", role: "assistant", content: "first I will edit" },
            edit("1"),
            read("2", "/x/b.ts"),
            { kind: "message", id: "n", role: "assistant", content: "now build" },
            bash("3"),
        ];
        const units = groupItems(items, verbose);
        units.forEach((unit, i) => {
            const prev = units[i - 1];
            const drawn = renderFrame(
                <RenderUnitView unit={unit} prev={prev} expanded={verbose} />,
                80,
            ).split("\n").length;
            expect(estimateUnitHeight(unit, prev, 80, verbose)).toBe(drawn);
        });
    });
});
