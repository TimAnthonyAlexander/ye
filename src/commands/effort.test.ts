import { describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG } from "../config/defaults.ts";
import type { ConfigEdit } from "../config/edit.ts";
import type { ReasoningEffort } from "../config/index.ts";
import { EffortCommand } from "./effort.ts";
import type { SlashCommandContext } from "./types.ts";

const makeCtx = (providerId = "anthropic", pickResult: string | null = null) => {
    const messages: string[] = [];
    const edits: ConfigEdit[] = [];
    let session: ReasoningEffort | undefined;
    const ctx = {
        providerId,
        config: DEFAULT_CONFIG,
        addSystemMessage: (text: string) => messages.push(text),
        saveConfigEdits: async (e: readonly ConfigEdit[]) => {
            edits.push(...e);
        },
        pick: async () => pickResult,
        getSessionEffort: () => session,
        setSessionEffort: (e: ReasoningEffort | undefined) => {
            session = e;
        },
    } as unknown as SlashCommandContext;
    return { ctx, messages, edits, session: () => session };
};

describe("/effort", () => {
    test("a level is saved as the default", async () => {
        const t = makeCtx();
        await EffortCommand.execute("xhigh", t.ctx);
        expect(t.edits).toEqual([{ path: "defaultModel.effort", value: "xhigh" }]);
        expect(t.session()).toBeUndefined();
    });

    test("max holds for the session and is never saved", async () => {
        const t = makeCtx();
        await EffortCommand.execute("MAX", t.ctx);
        expect(t.edits).toEqual([]);
        expect(t.session()).toBe("max");
    });

    test("auto removes the saved level and ends a session max", async () => {
        const t = makeCtx();
        await EffortCommand.execute("max", t.ctx);
        await EffortCommand.execute("auto", t.ctx);
        expect(t.edits).toEqual([{ path: "defaultModel.effort", value: undefined }]);
        expect(t.session()).toBeUndefined();
    });

    test("the picker's choice applies", async () => {
        const t = makeCtx("anthropic", "low");
        await EffortCommand.execute("", t.ctx);
        expect(t.edits).toEqual([{ path: "defaultModel.effort", value: "low" }]);
    });

    test("a provider that ignores effort says so", async () => {
        const t = makeCtx("openrouter");
        await EffortCommand.execute("high", t.ctx);
        expect(t.messages[0]).toContain("openrouter does not use an effort level");
    });

    test("an unknown level is refused", async () => {
        const t = makeCtx();
        const out = await EffortCommand.execute("turbo", t.ctx);
        expect(out.kind).toBe("error");
    });
});
