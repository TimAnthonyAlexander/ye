import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSystemPrompt } from "../pipeline/systemPrompt.ts";
import { isDefaultStyle, loadOutputStyles, resolveOutputStyle } from "./index.ts";

let root: string;
let dirs: { claudeUser: string; user: string };

const write = (dir: string, file: string, text: string): void => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file), text);
};

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ye-styles-"));
    dirs = { claudeUser: join(root, "home-claude"), user: join(root, "home-ye") };
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

describe("loadOutputStyles", () => {
    test("built-ins are always there", () => {
        const names = loadOutputStyles(root, dirs).map((s) => s.name);
        expect(names).toEqual(["Proactive", "Concise", "Explanatory", "Learning"]);
    });

    test("a custom file takes its frontmatter, else its file name", () => {
        write(
            join(root, ".ye", "output-styles"),
            "diagrams.md",
            "---\nname: Diagrams first\ndescription: Lead with a diagram\nkeep-coding-instructions: true\n---\n\nStart with a diagram.\n",
        );
        write(dirs.user, "pirate.md", "Talk like a pirate.\n");
        const styles = loadOutputStyles(root, dirs);
        const diagrams = resolveOutputStyle("diagrams FIRST", styles);
        expect(diagrams?.description).toBe("Lead with a diagram");
        expect(diagrams?.keepCodingInstructions).toBe(true);
        expect(diagrams?.instructions).toBe("Start with a diagram.");
        const pirate = resolveOutputStyle("pirate", styles);
        expect(pirate?.keepCodingInstructions).toBe(false);
        expect(pirate?.source).toBe("user");
    });

    test("project beats user, .ye beats .claude, custom beats built-in", () => {
        write(dirs.claudeUser, "x.md", "claude user");
        write(dirs.user, "x.md", "ye user");
        write(join(root, ".claude", "output-styles"), "x.md", "claude project");
        expect(resolveOutputStyle("x", loadOutputStyles(root, dirs))?.instructions).toBe(
            "claude project",
        );
        write(join(root, ".ye", "output-styles"), "concise.md", "my concise");
        expect(resolveOutputStyle("Concise", loadOutputStyles(root, dirs))?.source).toBe("project");
    });

    test("an empty file loads nothing", () => {
        write(dirs.user, "empty.md", "---\nname: Empty\n---\n");
        expect(resolveOutputStyle("Empty", loadOutputStyles(root, dirs))).toBeNull();
    });
});

describe("resolveOutputStyle", () => {
    test("default and unknown names are the default style", () => {
        const styles = loadOutputStyles(root, dirs);
        expect(isDefaultStyle(undefined)).toBe(true);
        expect(isDefaultStyle("Default")).toBe(true);
        expect(resolveOutputStyle("default", styles)).toBeNull();
        expect(resolveOutputStyle("gone", styles)).toBeNull();
    });
});

describe("the system prompt", () => {
    const env = {
        cwd: "/p",
        mode: "NORMAL" as const,
        model: "claude-opus-5-5",
        platform: "darwin",
        date: "2026-12-17",
        providerId: "anthropic",
    };

    test("ends with the style block", () => {
        const style = resolveOutputStyle("Concise", loadOutputStyles(root, dirs))!;
        const prompt = buildSystemPrompt({ ...env, outputStyle: style });
        expect(prompt.endsWith(style.instructions)).toBe(true);
        expect(prompt).toContain("# Output style: Concise");
        expect(prompt).toContain("# Doing tasks");
    });

    test("a custom style without keep-coding-instructions drops the coding block", () => {
        write(dirs.user, "writer.md", "You are a writing assistant.");
        const style = resolveOutputStyle("writer", loadOutputStyles(root, dirs))!;
        expect(buildSystemPrompt({ ...env, outputStyle: style })).not.toContain("# Doing tasks");
        expect(buildSystemPrompt(env)).toContain("# Doing tasks");
    });
});
