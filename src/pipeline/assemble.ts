import { userInfo } from "node:os";
import { join } from "node:path";
import { mcpInstructions } from "../mcp/manager.ts";
import { isDefaultStyle, loadOutputStyles, resolveOutputStyle } from "../outputStyles/index.ts";
import { readNotesHierarchy } from "../memory/index.ts";
import type { Message } from "../providers/index.ts";
import { USER_PLAN_FILE } from "../storage/paths.ts";
import { userShell } from "../tools/bash/shell.ts";
import type { SelectedMemoryEntry, SessionState } from "./state.ts";
import { buildSystemPrompt, usesSmallPrompt } from "./systemPrompt.ts";

const safeUsername = (): string | undefined => {
    try {
        const u = userInfo().username;
        return u.length > 0 ? u : undefined;
    } catch {
        return undefined;
    }
};

// ~3k tokens. A large notes file (this repo's is ~35k tokens) would otherwise
// fill a small window on its own, and a local model reads it at ~50 tokens/s.
export const SMALL_NOTES_MAX_CHARS = 12_000;

// Cut at the last heading in the second half of the budget, else at the last
// paragraph break, so the model gets whole sections.
export const capNotes = (notes: string, maxChars: number): string => {
    if (notes.length <= maxChars) return notes;
    const head = notes.slice(0, maxChars);
    const heading = head.lastIndexOf("\n#");
    const paragraph = head.lastIndexOf("\n\n");
    const at = heading > maxChars / 2 ? heading : paragraph > 0 ? paragraph : maxChars;
    return `${head.slice(0, at).trimEnd()}\n\n[Project notes cut to fit a small context: ${at} of ${notes.length} characters shown. Read the notes file named above for the rest when it matters.]`;
};

export const loadProjectNotes = async (projectRoot: string, small: boolean): Promise<string> => {
    const hierarchy = await readNotesHierarchy(projectRoot);
    return small ? capNotes(hierarchy, SMALL_NOTES_MAX_CHARS) : hierarchy;
};

const buildNotesBlock = async (projectRoot: string, small: boolean): Promise<string | null> => {
    const notes = await loadProjectNotes(projectRoot, small);
    if (notes.length === 0) return null;
    return `# Project notes\n\n${notes}`;
};

const readPlanFile = async (path: string): Promise<string | null> => {
    try {
        const text = (await Bun.file(path).text()).trim();
        return text.length > 0 ? text : null;
    } catch {
        return null;
    }
};

// User-supplied PLAN-mode planning style. Project `.ye/plan.md` wins over the
// global `~/.ye/plan.md`, mirroring the notes hierarchy's project-over-user
// precedence. Absent, empty, or unreadable files fall through to null so PLAN
// keeps its built-in template.
const readPlanOverride = async (projectRoot: string): Promise<string | null> => {
    return (
        (await readPlanFile(join(projectRoot, ".ye", "plan.md"))) ?? readPlanFile(USER_PLAN_FILE)
    );
};

const buildMemoryBlock = (selected: readonly SelectedMemoryEntry[] | null): string | null => {
    if (!selected || selected.length === 0) return null;
    const sections = selected.map(
        (entry) => `----- ${entry.title} (${entry.path}) -----\n\n${entry.content}`,
    );
    return `# Auto-memory\n\n${sections.join("\n\n")}`;
};

export interface AssembleInput {
    readonly state: SessionState;
    readonly model: string;
    readonly providerId: string;
}

// Step 3: build the messages array sent to the model.
// Parent: full system prompt + project notes hierarchy + auto-memory selection.
// Subagent: honor `systemPromptOverride` (never auto-memory) so the subagent
// gets exactly the role/tool framing its kind specifies. A custom agent also
// gets the notes hierarchy unless its file opts out with `omitClaudeMd`.
export const assemble = async ({ state, model, providerId }: AssembleInput): Promise<Message[]> => {
    const small = usesSmallPrompt({ providerId, model, contextWindow: state.contextWindow });
    if (state.systemPromptOverride) {
        const notes = state.includeNotes ? await buildNotesBlock(state.projectRoot, small) : null;
        const content = notes
            ? `${state.systemPromptOverride}\n\n${notes}`
            : state.systemPromptOverride;
        return [{ role: "system", content }, ...state.history];
    }

    const username = safeUsername();
    const planOverride = state.mode === "PLAN" ? await readPlanOverride(state.projectRoot) : null;
    const outputStyle = isDefaultStyle(state.outputStyle)
        ? null
        : resolveOutputStyle(state.outputStyle, loadOutputStyles(state.projectRoot));
    const systemBody = buildSystemPrompt({
        cwd: state.projectRoot,
        mode: state.mode,
        model,
        platform: process.platform,
        date: new Date().toISOString().slice(0, 10),
        providerId,
        contextWindow: state.contextWindow,
        ...(username ? { username } : {}),
        ...(process.platform !== "win32" ? { shell: userShell()?.kind ?? "sh" } : {}),
        ...(planOverride ? { planOverride } : {}),
        ...(outputStyle ? { outputStyle } : {}),
    });
    const notes = await buildNotesBlock(state.projectRoot, small);
    const memory = buildMemoryBlock(state.selectedMemory);

    const mcp = small ? null : mcpInstructions();

    const parts = [systemBody];
    if (notes) parts.push(notes);
    if (mcp) parts.push(mcp);
    if (memory) parts.push(memory);

    const systemMessage: Message = {
        role: "system",
        content: parts.join("\n\n"),
    };

    return [systemMessage, ...state.history];
};
