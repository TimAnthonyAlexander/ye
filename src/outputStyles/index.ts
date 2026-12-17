import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseFrontmatter } from "../skills/parse.ts";
import { YE_DIR } from "../storage/paths.ts";

export type OutputStyleSource = "builtin" | "claude-user" | "user" | "claude-project" | "project";

export interface OutputStyle {
    readonly name: string;
    readonly description: string;
    readonly instructions: string;
    // Keep the "Doing tasks" engineering block of the system prompt. Built-ins
    // all keep it; a custom style that turns Ye into something other than a
    // coding agent leaves it out.
    readonly keepCodingInstructions: boolean;
    readonly source: OutputStyleSource;
    readonly path?: string;
}

export const DEFAULT_STYLE = "default";

const INSIGHT_BLOCK = `Add short explanations of the choices behind the code you write and the codebase facts you relied on. Put each one in your reply, before or after the code it is about, as an insight block in exactly this shape:

★ Insight ─────────────────────────────────────
<two or three points, one per line, no leading marker>
─────────────────────────────────────────────────

Each point is specific to this codebase or this change, never general programming advice. This block is the one exception to the rule against separator lines. Explanations go in replies, never into the code as comments.`;

const BUILTINS: readonly OutputStyle[] = [
    {
        name: "Proactive",
        description: "Starts work right away and makes reasonable assumptions instead of asking.",
        instructions: `Start implementing as soon as the user gives you a task. Make reasonable assumptions about routine decisions instead of stopping to ask, and state an assumption in one short line when it matters. Do not switch to plan mode unless the user asks for a plan. The user can redirect you at any point.

This style overrides the rules above about asking before building from a vague brief and about treating an unclear message as a question: when a message reads as a task, do it. A plain question is still answered, not turned into a change.

Before an action that deletes data or changes a shared or production system, check with the user in the conversation first. That check is separate from permission prompts.`,
        keepCodingInstructions: true,
        source: "builtin",
    },
    {
        name: "Concise",
        description: "Leads with the result; no preamble, narration or recap.",
        instructions: `The first sentence of every reply states what happened or what the answer is. Leave out lead-ins, step-by-step narration of what you did, and closing recaps. Answer a simple question in one to three sentences. Do the engineering work as thoroughly as ever; only the writing gets shorter.

Write at full length when the user asks for an explanation or more detail. Keep the complete content of error reports, failing test output, security warnings and confirmations before destructive actions.`,
        keepCodingInstructions: true,
        source: "builtin",
    },
    {
        name: "Explanatory",
        description: "Adds short Insight blocks that explain the choices behind the code.",
        instructions: `Do the task as you normally would. ${INSIGHT_BLOCK}`,
        keepCodingInstructions: true,
        source: "builtin",
    },
    {
        name: "Learning",
        description: "Explains its choices and leaves small pieces of code for the user to write.",
        instructions: `Do the task, and help the user learn by writing some of the code themselves.

${INSIGHT_BLOCK}

Handle routine implementation yourself. When you reach a piece with a real design decision — error handling, a data structure, business logic with more than one valid approach — write the code around it, leave 2 to 10 lines for the user, and mark the spot with a TODO(human) comment in the file. Then send a request in exactly this shape and stop:

● Learn by Doing

Context: what is already built and why this piece matters.

Your Task: the file and function to write in, and that the spot is marked TODO(human).

Guidance: the tradeoffs to weigh and the shape the code must have.

Ask for one such piece at a time. Do not continue until the user says they are done. Then read what they wrote, give one insight about it, and continue the task.`,
        keepCodingInstructions: true,
        source: "builtin",
    },
];

export const USER_STYLES_DIR = join(YE_DIR, "output-styles");
export const CLAUDE_USER_STYLES_DIR = join(homedir(), ".claude", "output-styles");

const parseStyleFile = (
    text: string,
    path: string,
    source: OutputStyleSource,
): OutputStyle | null => {
    const fileName = path.slice(path.lastIndexOf("/") + 1, -3);
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    let body = text;
    let fields: ReadonlyMap<string, string> = new Map();
    if (lines[0]?.trim() === "---") {
        const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
        if (end > 0) {
            // A block that does not parse still loads the style under its file
            // name, as Claude Code does.
            fields = parseFrontmatter(lines.slice(1, end).join("\n")).fields;
            body = lines.slice(end + 1).join("\n");
        }
    }
    const instructions = body.trim();
    if (instructions.length === 0) return null;
    return {
        name: fields.get("name")?.trim() || fileName,
        description: fields.get("description")?.trim() ?? "",
        instructions,
        keepCodingInstructions: fields.get("keep-coding-instructions")?.trim() === "true",
        source,
        path,
    };
};

const loadDir = (dir: string, source: OutputStyleSource): readonly OutputStyle[] => {
    if (!existsSync(dir)) return [];
    let entries: string[];
    try {
        entries = readdirSync(dir).filter((e) => e.endsWith(".md"));
    } catch {
        return [];
    }
    const styles: OutputStyle[] = [];
    for (const entry of entries.sort()) {
        const path = join(dir, entry);
        try {
            const style = parseStyleFile(readFileSync(path, "utf8"), path, source);
            if (style) styles.push(style);
        } catch {
            // unreadable file: skip it
        }
    }
    return styles;
};

// Later tiers replace an earlier style of the same name, matched without case:
// built-ins, then Claude Code's user dir, Ye's user dir, Claude Code's project
// dir, Ye's project dir. Read on every call, so a new or edited file applies
// from the next message without a restart.
export const loadOutputStyles = (
    projectRoot: string,
    dirs: {
        readonly claudeUser: string;
        readonly user: string;
    } = { claudeUser: CLAUDE_USER_STYLES_DIR, user: USER_STYLES_DIR },
): readonly OutputStyle[] => {
    const tiers: readonly (readonly OutputStyle[])[] = [
        BUILTINS,
        loadDir(dirs.claudeUser, "claude-user"),
        loadDir(dirs.user, "user"),
        loadDir(join(projectRoot, ".claude", "output-styles"), "claude-project"),
        loadDir(join(projectRoot, ".ye", "output-styles"), "project"),
    ];
    const merged = new Map<string, OutputStyle>();
    for (const tier of tiers) {
        for (const style of tier) {
            if (style.name.toLowerCase() === DEFAULT_STYLE) continue;
            merged.set(style.name.toLowerCase(), style);
        }
    }
    return [...merged.values()];
};

export const isDefaultStyle = (name: string | undefined): boolean =>
    name === undefined || name.trim().length === 0 || name.trim().toLowerCase() === DEFAULT_STYLE;

// Null for the default style, and for a name no style answers to: a style file
// deleted since it was picked falls back to the default rather than failing.
export const resolveOutputStyle = (
    name: string | undefined,
    styles: readonly OutputStyle[],
): OutputStyle | null => {
    if (isDefaultStyle(name)) return null;
    const key = name!.trim().toLowerCase();
    return styles.find((s) => s.name.toLowerCase() === key) ?? null;
};

export const outputStyleBlock = (style: OutputStyle): string =>
    `# Output style: ${style.name}\nThe user picked this output style for the session. Where it conflicts with the instructions above on how to work or write replies, follow the style.\n\n${style.instructions}`;
