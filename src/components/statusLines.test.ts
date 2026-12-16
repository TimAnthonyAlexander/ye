import { describe, expect, test } from "bun:test";
import { toolStatusLine } from "./runSummary.ts";
import { permissionStatusLine, replyStatusLine } from "./statusLines.ts";

const call = (name: string, args: Record<string, unknown>) => ({ id: "1", name, args });

describe("toolStatusLine", () => {
    test("routine tools read with their live verb", () => {
        expect(toolStatusLine("Bash", { command: "bun test\nmore" })).toBe("Running bun test");
    });

    test("other tools fall back to their name", () => {
        expect(toolStatusLine("TodoWrite", { todos: [] })).toBe("TodoWrite");
    });
});

describe("permissionStatusLine", () => {
    test("tool call", () => {
        expect(
            permissionStatusLine({
                reason: "tool_use",
                toolCall: call("Bash", { command: "rm -rf dist" }),
            }),
        ).toBe("Allow Bash: rm -rf dist");
    });

    test("plan approval", () => {
        expect(
            permissionStatusLine({
                reason: "exit_plan_mode",
                toolCall: call("ExitPlanMode", { plan: "x" }),
            }),
        ).toBe("Approve the plan");
    });
});

describe("replyStatusLine", () => {
    test("first non-empty line without markdown markers", () => {
        expect(replyStatusLine("\n## **Fixed** the `parser`\n\nmore")).toBe("Fixed the parser");
        expect(replyStatusLine("- done with __init__")).toBe("done with __init__");
    });

    test("empty reply", () => {
        expect(replyStatusLine("")).toBe("");
    });
});
