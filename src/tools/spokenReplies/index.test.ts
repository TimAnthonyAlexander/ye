import { afterEach, describe, expect, test } from "bun:test";
import { isSpokenModeOn, setSpokenMode, setSpokenModeAvailable } from "../../voice/spokenMode.ts";
import { listTools } from "../registry.ts";
import type { ToolContext } from "../types.ts";
import { SpokenRepliesTool } from "./index.ts";

afterEach(() => {
    setSpokenModeAvailable(false);
    setSpokenMode(false);
});

const mainChat = { subagentContext: {} } as unknown as ToolContext;
const subagent = {} as unknown as ToolContext;

describe("SpokenReplies", () => {
    test("turns the mode on and off", async () => {
        setSpokenModeAvailable(true);
        expect(isSpokenModeOn()).toBe(false);
        expect((await SpokenRepliesTool.execute({ on: true }, mainChat)).ok).toBe(true);
        expect(isSpokenModeOn()).toBe(true);
        await SpokenRepliesTool.execute({ on: false }, mainChat);
        expect(isSpokenModeOn()).toBe(false);
    });

    test("a subagent cannot turn it on", async () => {
        setSpokenModeAvailable(true);
        const result = await SpokenRepliesTool.execute({ on: true }, subagent);
        expect(result.ok).toBe(false);
        expect(isSpokenModeOn()).toBe(false);
    });

    test("offered only while hands-free speech is set up", () => {
        const names = () => listTools().map((t) => t.name);
        expect(names()).not.toContain("SpokenReplies");
        setSpokenModeAvailable(true);
        expect(names()).toContain("SpokenReplies");
    });

    test("losing hands-free speech turns the mode off", () => {
        setSpokenModeAvailable(true);
        setSpokenMode(true);
        setSpokenModeAvailable(false);
        expect(isSpokenModeOn()).toBe(false);
    });
});
