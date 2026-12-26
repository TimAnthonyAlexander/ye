import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { indexLink, memoryStore, type MemoryStore } from "../../memory/store.ts";
import { atomicWrite } from "../fs.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";

interface SaveMemoryArgs {
    readonly title: string;
    readonly hook: string;
    readonly content: string;
    readonly global?: boolean;
}

interface SaveMemoryResult {
    readonly path: string;
    readonly indexPath: string;
}

// Exported so ForgetMemory resolves a title to the same file this wrote.
export const memorySlug = (title: string): string => {
    const slug = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
    return slug.length > 0 ? slug : "memory";
};

const oneLine = (s: string): string => s.replace(/[\r\n]+/g, " ").trim();

export const saveMemoryIn = async (
    store: MemoryStore,
    args: SaveMemoryArgs,
): Promise<ToolResult<SaveMemoryResult>> => {
    const title = oneLine(args.title);
    const hook = oneLine(args.hook);
    const content = args.content;

    if (title.length === 0) return { ok: false, error: "title must be non-empty" };
    if (hook.length === 0) return { ok: false, error: "hook must be non-empty" };
    if (content.trim().length === 0) {
        return { ok: false, error: "content must be non-empty" };
    }

    await mkdir(store.dir, { recursive: true });

    const filename = `${memorySlug(title)}.md`;
    const path = join(store.dir, filename);
    if (await Bun.file(path).exists()) {
        return {
            ok: false,
            error: `memory already exists at ${filename}. Pick a more specific title or update the existing file directly.`,
        };
    }

    await atomicWrite(path, content.endsWith("\n") ? content : `${content}\n`);

    const { indexPath } = store;
    await mkdir(dirname(indexPath), { recursive: true });
    const indexEntry = `- [${title}](${indexLink(store, filename)}) — ${hook}\n`;
    const existing = (await Bun.file(indexPath).exists()) ? await Bun.file(indexPath).text() : "";
    const separator = existing.length === 0 || existing.endsWith("\n") ? "" : "\n";
    await atomicWrite(indexPath, `${existing}${separator}${indexEntry}`);

    return { ok: true, value: { path, indexPath } };
};

const execute = async (
    rawArgs: unknown,
    ctx: ToolContext,
): Promise<ToolResult<SaveMemoryResult>> => {
    const v = validateArgs<SaveMemoryArgs>(rawArgs, SaveMemoryTool.schema);
    if (!v.ok) return v;
    return saveMemoryIn(memoryStore(v.value.global === true, ctx.projectId), v.value);
};

export const SaveMemoryTool: Tool<SaveMemoryArgs, SaveMemoryResult> = {
    name: "SaveMemory",
    description:
        "Save a memory to the current project's memory store. Writes a new markdown file " +
        "under the project's memory directory and appends an index entry to MEMORY.md, so " +
        "every future session on this project sees its title and hook. " +
        "Use this for facts, preferences, or feedback that should outlive the current session. " +
        "When a saved memory already covers it, Edit that file instead of saving another. " +
        "Args: `title` (short label, becomes the filename), `hook` (one line that is always in " +
        "view: state the rule itself), `content` (the memory body in markdown), `global` (optional: " +
        "true saves it for every project instead, in ~/.ye/memory. Leave it out unless the " +
        "user asks for the memory to apply globally or across all projects).",
    annotations: { readOnlyHint: false },
    schema: {
        type: "object",
        required: ["title", "hook", "content"],
        properties: {
            title: { type: "string" },
            hook: { type: "string" },
            content: { type: "string" },
            global: { type: "boolean" },
        },
    },
    execute,
};
