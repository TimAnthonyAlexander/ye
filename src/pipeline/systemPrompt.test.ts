import { describe, expect, test } from "bun:test";
import {
    buildSmallSystemPrompt,
    buildSystemPrompt,
    usesSmallPrompt,
    type SystemPromptEnv,
} from "./systemPrompt.ts";

const env = (overrides: Partial<SystemPromptEnv> = {}): SystemPromptEnv => ({
    cwd: "/tmp/proj",
    mode: "NORMAL",
    model: "gpt-5-codex",
    platform: "darwin",
    date: "2026-05-11",
    providerId: "openai",
    ...overrides,
});

const PERSISTENCE_MARKER = "# Persistence";

describe("buildSystemPrompt — small-prompt routing", () => {
    test("R1 ollama provider always routes to small prompt", () => {
        const full = buildSystemPrompt(env({ providerId: "ollama", model: "llama3.1:70b" }));
        const small = buildSmallSystemPrompt(env({ providerId: "ollama", model: "llama3.1:70b" }));
        expect(full).toBe(small);
    });

    test("R2 model name with `-mini` segment routes to small prompt", () => {
        const out = buildSystemPrompt(env({ model: "gpt-5.1-codex-mini" }));
        const small = buildSmallSystemPrompt(env({ model: "gpt-5.1-codex-mini" }));
        expect(out).toBe(small);
    });

    test("R3 model name with `-nano` segment routes to small prompt", () => {
        const out = buildSystemPrompt(env({ model: "gpt-5.4-nano" }));
        const small = buildSmallSystemPrompt(env({ model: "gpt-5.4-nano" }));
        expect(out).toBe(small);
    });

    test("R4 `gemini` (contains 'mini' as substring) does NOT trigger small prompt", () => {
        const out = buildSystemPrompt(
            env({ providerId: "openrouter", model: "google/gemini-flash-latest" }),
        );
        const small = buildSmallSystemPrompt(
            env({ providerId: "openrouter", model: "google/gemini-flash-latest" }),
        );
        // Full prompt is much longer than the small one — direct sanity check.
        expect(out).not.toBe(small);
        expect(out.length).toBeGreaterThan(small.length * 3);
    });

    test("R6 a context window under 64k routes to small prompt, whatever the model", () => {
        const e = env({ providerId: "openrouter", model: "qwen/qwen3", contextWindow: 16_384 });
        expect(buildSystemPrompt(e)).toBe(buildSmallSystemPrompt(e));
        const wide = env({ providerId: "openrouter", model: "qwen/qwen3", contextWindow: 131_072 });
        expect(buildSystemPrompt(wide)).not.toBe(buildSmallSystemPrompt(wide));
    });

    test("R7 llama-server always routes to small prompt, even with a large window", () => {
        const e = env({ providerId: "llama", model: "Qwen3.6-35B", contextWindow: 131_072 });
        expect(buildSystemPrompt(e)).toBe(buildSmallSystemPrompt(e));
        expect(usesSmallPrompt(e)).toBe(true);
    });

    test("R5 non-mini OpenAI model gets the full prompt with persistence block", () => {
        const out = buildSystemPrompt(env({ model: "gpt-5-codex" }));
        expect(out).toContain("# Persistence (OpenAI agentic loop)");
    });
});

describe("Monitor documentation", () => {
    test("R11 full prompt documents Monitor and KillMonitor", () => {
        const out = buildSystemPrompt(env({ providerId: "openrouter", model: "gpt-5-codex" }));
        expect(out).toContain("## Monitor");
        expect(out).toContain("KillMonitor");
        expect(out).toContain("condition_met");
    });

    test("R12 compact prompt documents Monitor", () => {
        const out = buildSmallSystemPrompt(env({ providerId: "ollama", model: "llama3.1:70b" }));
        expect(out).toContain("## Monitor {");
        expect(out).toContain("KillMonitor");
    });

    test("R13 both variants tie Monitor to the forbidden echo/sleep loop", () => {
        for (const out of [
            buildSystemPrompt(env({ providerId: "openrouter", model: "gpt-5-codex" })),
            buildSmallSystemPrompt(env({ providerId: "ollama", model: "llama3.1:70b" })),
        ]) {
            expect(out).toContain("`echo`/`sleep`");
        }
    });
});

describe("question vs. work order", () => {
    test("R14 both variants draw the bright line at the first state-modifying call", () => {
        for (const out of [
            buildSystemPrompt(env({ providerId: "openrouter", model: "gpt-5-codex" })),
            buildSmallSystemPrompt(env({ providerId: "ollama", model: "llama3.1:70b" })),
        ]) {
            expect(out).toContain("is not an instruction to do it");
            expect(out).toContain("bright line is your first state-modifying call");
        }
    });

    test("R15 OpenAI persistence does not license unrequested implementation", () => {
        for (const out of [
            buildSystemPrompt(env({ providerId: "openai", model: "gpt-5-codex" })),
            buildSmallSystemPrompt(env({ providerId: "openai", model: "gpt-5.1-codex-mini" })),
        ]) {
            expect(out).toContain(PERSISTENCE_MARKER);
            expect(out).toMatch(/does not authorize/);
        }
    });
});

describe("output register", () => {
    const variants = () => [
        buildSystemPrompt(env({ providerId: "openrouter", model: "gpt-5-codex" })),
        buildSystemPrompt(env({ providerId: "openrouter", model: "gpt-5-codex", mode: "PLAN" })),
        buildSmallSystemPrompt(env({ providerId: "ollama", model: "llama3.1:70b" })),
    ];

    // The renderer parses `**bold**`, backticks and tables only
    // (components/markdownBlocks.ts), so a single asterisk reaches the terminal as
    // a literal asterisk. The prompt used to model `*italic*` 19 times while
    // banning it once, and the models copied the prompt rather than the rule.
    test("R21 no prompt variant uses single-asterisk italics", () => {
        for (const out of variants()) {
            const bare = out.replace(/`[^`]*`/g, "").replaceAll("**", "");
            expect(bare).not.toContain("*");
        }
    });

    // Tables render as a grid since the renderer learned them; a prompt that still
    // bans them keeps the model from using the one structure that now draws well.
    test("R23 every variant says tables render and none bans them", () => {
        for (const out of variants()) {
            expect(out).toMatch(/renders[^.\n]*tables/);
            expect(out).not.toMatch(/no tables/i);
        }
    });

    test("R22 both variants separate the progress-line register from the answer", () => {
        for (const out of variants()) {
            expect(out).toContain("Two registers");
            expect(out).toMatch(/unverified explanation in a progress line/i);
        }
    });
});

describe("PLAN plan.md override", () => {
    const TEMPLATE_MARKER = "## Required plan template";
    const SKELETON_MARKER = "This is the user's planning style. Follow it exactly:";
    const full = (overrides: Partial<SystemPromptEnv> = {}) =>
        buildSystemPrompt(env({ providerId: "openrouter", model: "gpt-5-codex", ...overrides }));

    test("R16 PLAN without an override keeps the built-in template", () => {
        const out = full({ mode: "PLAN" });
        expect(out).toContain(TEMPLATE_MARKER);
        expect(out).not.toContain(SKELETON_MARKER);
    });

    test("R17 PLAN with an override swaps the template for the skeleton and wraps the text", () => {
        const out = full({ mode: "PLAN", planOverride: "Explain each step simply." });
        expect(out).not.toContain(TEMPLATE_MARKER);
        expect(out).toContain(SKELETON_MARKER);
        expect(out).toContain(">>>\nExplain each step simply.\n<<<");
    });

    test("R18 the skeleton keeps the survey-first and verification guarantees", () => {
        const out = full({ mode: "PLAN", planOverride: "Keep it casual." });
        expect(out).toContain("Survey before drafting");
        expect(out).toContain("End on verification");
        expect(out).toContain("ExitPlanMode");
    });

    test("R19 a blank override is treated as no override", () => {
        const out = full({ mode: "PLAN", planOverride: "   \n  " });
        expect(out).toContain(TEMPLATE_MARKER);
        expect(out).not.toContain(SKELETON_MARKER);
    });

    test("R20 an override outside PLAN mode changes nothing", () => {
        const out = full({ mode: "NORMAL", planOverride: "Explain each step simply." });
        expect(out).not.toContain(SKELETON_MARKER);
        expect(out).not.toContain(TEMPLATE_MARKER);
    });
});

describe("buildSmallSystemPrompt — OpenAI persistence", () => {
    test("R6 OpenAI + NORMAL includes the persistence block", () => {
        const out = buildSmallSystemPrompt(env({ providerId: "openai", mode: "NORMAL" }));
        expect(out).toContain(PERSISTENCE_MARKER);
    });

    test("R7 OpenAI + AUTO includes the persistence block", () => {
        const out = buildSmallSystemPrompt(env({ providerId: "openai", mode: "AUTO" }));
        expect(out).toContain(PERSISTENCE_MARKER);
    });

    test("R8 OpenAI + PLAN omits the persistence block (PLAN is conversational)", () => {
        const out = buildSmallSystemPrompt(env({ providerId: "openai", mode: "PLAN" }));
        expect(out).not.toContain(PERSISTENCE_MARKER);
    });

    test("R9 non-OpenAI providers never get the persistence block, regardless of mode", () => {
        for (const providerId of ["ollama", "anthropic", "openrouter", "deepseek"]) {
            for (const mode of ["NORMAL", "AUTO", "PLAN"] as const) {
                const out = buildSmallSystemPrompt(env({ providerId, mode }));
                expect(out).not.toContain(PERSISTENCE_MARKER);
            }
        }
    });

    test("R10 small + OpenAI + mini model carries through buildSystemPrompt", () => {
        const out = buildSystemPrompt(
            env({ providerId: "openai", model: "gpt-5.1-codex-mini", mode: "NORMAL" }),
        );
        expect(out).toContain(PERSISTENCE_MARKER);
        // And it's the small prompt — full would contain the bigger persistence header.
        expect(out).not.toContain("# Persistence (OpenAI agentic loop)");
    });
});
