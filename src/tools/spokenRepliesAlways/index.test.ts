import { afterEach, describe, expect, test } from "bun:test";
import {
    isSpokenModeOn,
    isSpokenModeSaved,
    setSpokenMode,
    setSpokenModeAvailable,
    setSpokenModeSaved,
    setSpokenModeSaver,
} from "../../voice/spokenMode.ts";
import { listTools } from "../registry.ts";
import type { ToolContext } from "../types.ts";
import { SpokenRepliesAlwaysTool } from "./index.ts";

afterEach(() => {
    setSpokenModeAvailable(false);
    setSpokenMode(false);
    setSpokenModeSaved(false);
    setSpokenModeSaver(null);
});

const mainChat = { subagentContext: {} } as unknown as ToolContext;
const subagent = {} as unknown as ToolContext;

// Stands in for App: writes the "config" and reloads it.
const fakeConfig = (): { value: boolean | undefined } => {
    const config: { value: boolean | undefined } = { value: undefined };
    setSpokenModeSaver(async (on) => {
        config.value = on ? true : undefined;
        setSpokenModeSaved(config.value === true);
    });
    return config;
};

describe("SpokenRepliesAlways", () => {
    test("saves the mode to the config and turns it off there", async () => {
        setSpokenModeAvailable(true);
        const config = fakeConfig();
        expect((await SpokenRepliesAlwaysTool.execute({ on: true }, mainChat)).ok).toBe(true);
        expect(config.value).toBe(true);
        expect(isSpokenModeOn()).toBe(true);
        expect((await SpokenRepliesAlwaysTool.execute({ on: false }, mainChat)).ok).toBe(true);
        expect(config.value).toBeUndefined();
        expect(isSpokenModeOn()).toBe(false);
    });

    test("the saved mode survives the session reset /clear does", async () => {
        setSpokenModeAvailable(true);
        fakeConfig();
        await SpokenRepliesAlwaysTool.execute({ on: true }, mainChat);
        setSpokenMode(false);
        expect(isSpokenModeOn()).toBe(true);
        expect(isSpokenModeSaved()).toBe(true);
    });

    test("turning it off also ends the session setting", async () => {
        setSpokenModeAvailable(true);
        fakeConfig();
        setSpokenMode(true);
        await SpokenRepliesAlwaysTool.execute({ on: false }, mainChat);
        expect(isSpokenModeOn()).toBe(false);
    });

    test("fails when nothing can write the config", async () => {
        setSpokenModeAvailable(true);
        const result = await SpokenRepliesAlwaysTool.execute({ on: true }, mainChat);
        expect(result.ok).toBe(false);
        expect(isSpokenModeOn()).toBe(false);
    });

    test("a subagent cannot turn it on", async () => {
        setSpokenModeAvailable(true);
        const config = fakeConfig();
        const result = await SpokenRepliesAlwaysTool.execute({ on: true }, subagent);
        expect(result.ok).toBe(false);
        expect(config.value).toBeUndefined();
    });

    test("offered only while hands-free speech is set up", () => {
        const names = () => listTools().map((t) => t.name);
        expect(names()).not.toContain("SpokenRepliesAlways");
        setSpokenModeAvailable(true);
        expect(names()).toContain("SpokenRepliesAlways");
    });

    test("a saved mode reads as off while hands-free speech is not set up", () => {
        setSpokenModeSaved(true);
        expect(isSpokenModeOn()).toBe(false);
        setSpokenModeAvailable(true);
        expect(isSpokenModeOn()).toBe(true);
    });
});
