import { describe, expect, test } from "bun:test";
import type { Message, ProviderInput } from "../types.ts";
import { buildRequestBody, parseGptVersion } from "./adapt.ts";

const messages: readonly Message[] = [
    { role: "system", content: "you are an agent" },
    { role: "user", content: "hi" },
];

const body = (model: string, overrides: Partial<ProviderInput> = {}) =>
    buildRequestBody({ model, messages, temperature: 0.2, ...overrides });

describe("parseGptVersion", () => {
    test("reads major and minor; bare majors are .0; non-gpt ids are null", () => {
        expect(parseGptVersion("gpt-6.2-sol")).toEqual({ major: 6, minor: 2 });
        expect(parseGptVersion("gpt-6-luna")).toEqual({ major: 6, minor: 0 });
        expect(parseGptVersion("gpt-5-mini")).toEqual({ major: 5, minor: 0 });
        expect(parseGptVersion("codex-mini-latest")).toBeNull();
    });
});

describe("OpenAI buildRequestBody — sampling", () => {
    test("temperature only reaches the gpt-4.1 family", () => {
        expect(body("gpt-4.1").temperature).toBe(0.2);
        expect(body("gpt-4.1-mini").temperature).toBe(0.2);
        for (const model of [
            "gpt-5",
            "gpt-5.5",
            "gpt-6.2-sol",
            "gpt-6-luna",
            "codex-mini-latest",
        ]) {
            expect(body(model).temperature).toBeUndefined();
        }
    });
});

describe("OpenAI buildRequestBody — cache parameters", () => {
    test("gpt-5.1 through 5.5 keep prompt_cache_retention 24h", () => {
        for (const model of ["gpt-5.1", "gpt-5.4", "gpt-5.5"]) {
            const b = body(model);
            expect(b.prompt_cache_retention).toBe("24h");
            expect(b.prompt_cache_options).toBeUndefined();
        }
    });

    test("gpt-5.6+ and gpt-6.x use prompt_cache_options instead", () => {
        for (const model of ["gpt-5.6-sol", "gpt-6-luna", "gpt-6.3-astra"]) {
            const b = body(model);
            expect(b.prompt_cache_options).toEqual({ mode: "implicit", ttl: "12h" });
            expect(b.prompt_cache_retention).toBeUndefined();
        }
    });

    test("gpt-5.0 and gpt-4.1 get neither", () => {
        for (const model of ["gpt-5", "gpt-4.1"]) {
            const b = body(model);
            expect(b.prompt_cache_retention).toBeUndefined();
            expect(b.prompt_cache_options).toBeUndefined();
        }
    });
});

describe("OpenAI buildRequestBody — system content placement", () => {
    test("gpt-6.2+ moves system content into a leading developer message", () => {
        const b = body("gpt-6.2-sol");
        expect(b.instructions).toBeUndefined();
        expect(Array.isArray(b.input) && b.input[0]).toEqual({
            type: "message",
            role: "developer",
            content: "you are an agent",
        });
    });

    test("older models keep top-level instructions", () => {
        for (const model of ["gpt-6.1-sol", "gpt-6-luna", "gpt-5.5"]) {
            const b = body(model);
            expect(b.instructions).toBe("you are an agent");
            expect(Array.isArray(b.input) && b.input[0]).toMatchObject({ role: "user" });
        }
    });
});

describe("OpenAI buildRequestBody — reasoning effort", () => {
    test("gpt-6 models get a default effort like gpt-5 always did", () => {
        expect(body("gpt-6.2-sol").reasoning).toEqual({ effort: "medium", summary: "auto" });
        expect(body("gpt-5.4-mini").reasoning?.effort).toBe("low");
        expect(body("gpt-4.1").reasoning).toBeUndefined();
    });

    test("reasoning off maps to low, the floor every family accepts", () => {
        expect(
            body("gpt-6-luna", { providerOptions: { reasoning: false } }).reasoning?.effort,
        ).toBe("low");
    });

    test("none/minimal become low on 5.6+ and pass through on older models", () => {
        const explicit = (model: string, reasoningEffort: string) =>
            body(model, { providerOptions: { reasoningEffort } }).reasoning?.effort;
        expect(explicit("gpt-6.2-sol", "none")).toBe("low");
        expect(explicit("gpt-5.6-terra", "minimal")).toBe("low");
        expect(explicit("gpt-6.2-sol", "max")).toBe("max");
        expect(explicit("gpt-5.2", "minimal")).toBe("minimal");
    });

    test("the configured effort applies and is clamped on models without xhigh/max", () => {
        const configured = (model: string) =>
            body(model, { providerOptions: { effort: "xhigh" } }).reasoning?.effort;
        expect(configured("gpt-6.3-astra")).toBe("xhigh");
        expect(configured("gpt-5.5")).toBe("high");
    });
});
