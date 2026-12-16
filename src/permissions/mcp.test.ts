import { expect, test } from "bun:test";
import { displayToolName, summarizeArgs } from "../components/toolSummary.ts";
import { buildRequestBody } from "../providers/openai/adapt.ts";
import { decide, deriveAlwaysRule, toolNameMatches } from "./index.ts";

const call = (name: string, args: unknown = {}) => ({ id: "1", name, args });

test("server-level MCP rules name every tool of that server and nothing else", () => {
    expect(toolNameMatches("mcp__tola", "mcp__tola__get_task")).toBe(true);
    expect(toolNameMatches("mcp__tola__*", "mcp__tola__get_task")).toBe(true);
    expect(toolNameMatches("mcp__tola__get_task", "mcp__tola__get_task")).toBe(true);
    expect(toolNameMatches("mcp__tola", "mcp__tolax__get_task")).toBe(false);
    expect(toolNameMatches("mcp__tola__get", "mcp__tola__get_task")).toBe(false);
    expect(toolNameMatches("Read", "ReadX")).toBe(false);
});

test("a server rule allows or denies its tools through decide()", () => {
    const allow = decide({
        toolCall: call("mcp__tola__post_message"),
        mode: "NORMAL",
        rules: [{ effect: "allow", tool: "mcp__tola" }],
        isReadOnly: false,
    });
    expect(allow.kind).toBe("allow");
    const deny = decide({
        toolCall: call("mcp__tola__get_task"),
        mode: "AUTO",
        rules: [{ effect: "deny", tool: "mcp__tola__*" }],
        isReadOnly: true,
    });
    expect(deny.kind).toBe("deny");
});

test("PLAN allows a read-only MCP tool and blocks a writing one", () => {
    const plan = (isReadOnly: boolean) =>
        decide({ toolCall: call("mcp__tola__x"), mode: "PLAN", rules: [], isReadOnly }).kind;
    expect(plan(true)).toBe("allow");
    expect(plan(false)).toBe("deny");
});

test("always-allow on an MCP tool covers the tool, not its first argument", () => {
    expect(deriveAlwaysRule(call("mcp__tola__get_task", { key: "WEB-12" }))).toEqual({
        kind: "rule",
        rule: { effect: "allow", tool: "mcp__tola__get_task" },
        text: "mcp__tola__get_task",
    });
});

test("tool line shows server:tool and the scalar arguments", () => {
    expect(displayToolName("mcp__tola__get_task")).toBe("tola:get_task");
    expect(displayToolName("Read")).toBe("Read");
    expect(summarizeArgs("mcp__tola__get_task", { key: "WEB-12", opts: { a: 1 }, n: 3 })).toBe(
        "key=WEB-12, n=3",
    );
});

test("OpenAI receives an MCP schema untouched and non-strict", () => {
    const schema = { type: "object", properties: { q: { type: "string" } } };
    const body = buildRequestBody({
        model: "gpt-5.5",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ name: "mcp__a__b", description: "d", parameters: schema, strict: false }],
    } as never);
    const tool = (body as unknown as { tools: Array<{ strict: boolean; parameters: unknown }> })
        .tools[0];
    expect(tool?.strict).toBe(false);
    expect(tool?.parameters).toEqual(schema);
});
