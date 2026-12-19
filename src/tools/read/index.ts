import { basename } from "node:path";
import { IMAGE_PATH } from "../../images/paste.ts";
import { imageDir, prepareImageFile } from "../../images/prepare.ts";
import type { ImageToolValue } from "../../images/types.ts";
import { collectNestedNotes } from "../../memory/index.ts";
import { peekMonitorManager } from "../../monitors/index.ts";
import { peekBackgroundManager } from "../bash/background.ts";
import { prettyPath } from "../../ui/path.ts";
import { hashContent } from "../fs.ts";
import { notFoundMessage } from "../pathHints.ts";
import { toAbsolutePath } from "../paths.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";

interface ReadArgs {
    readonly path: string;
    readonly offset?: number;
    readonly limit?: number;
}

const DEFAULT_LIMIT = 2000;

// A lossy UTF-8 decode of a PNG is still a string, so nothing upstream of here
// notices. One 388KB screenshot decoded to 386k chars of U+FFFD and cost ~96k
// tokens in a single tool result, and the model — having "read" it — went on to
// critique a design it had never seen.
const BINARY_REPLACEMENT_RATIO = 0.01;

const isBinary = (text: string): boolean => {
    if (text.includes("\0")) return true;
    let replacements = 0;
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) === 0xfffd) replacements += 1;
    }
    return replacements / text.length > BINARY_REPLACEMENT_RATIO;
};

// The empty string after a final newline is not a line, so offset -50 means
// the last 50 lines of text.
const lineCount = (lines: readonly string[]): number =>
    lines.length > 1 && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;

// Nested notes are injected at most once per session, keyed by session id
// because subagents read files under their own.
const injectedNotes = new Set<string>();

const nestedNotesReminder = async (path: string, ctx: ToolContext): Promise<string> => {
    const notes = await collectNestedNotes(path, ctx.cwd);
    const fresh = notes.filter(
        (n) => n.path !== path && !injectedNotes.has(`${ctx.sessionId}\u0000${n.path}`),
    );
    if (fresh.length === 0) return "";

    for (const n of fresh) injectedNotes.add(`${ctx.sessionId}\u0000${n.path}`);

    const blocks = fresh.map((n) => `----- ${n.path} -----\n\n${n.content}`).join("\n\n");
    return `\n<system-reminder>\nNested project notes that apply to this file's directory and everything below it:\n\n${blocks}\n</system-reminder>`;
};

// Claude Code dropped TaskOutput and reads a background task's output file with
// Read, so a Claude model hands Read the task id itself. A bare
// "file not found" sends it hunting for the file; naming the tool that holds
// the output ends that in one call. The subagent manager is imported lazily: it
// pulls in the whole pipeline, and a static import from a tool module closes the
// registry → tool cycle for anything that imports this tool first.
const backgroundOutputHint = async (path: string, sessionId: string): Promise<string | null> => {
    const id = basename(path).replace(/\.(output|txt|log)$/, "");
    if (peekBackgroundManager(sessionId)?.poll(id) !== undefined) {
        return `"${id}" is a background shell, not a file. Its output is read with BashOutput (bash_id: "${id}"), or arrives on its own when it finishes.`;
    }
    const { getBackgroundSubagentManager } = await import("../../subagents/background.ts");
    if (getBackgroundSubagentManager(sessionId).poll(id) !== undefined) {
        return `"${id}" is a background subagent, not a file. Its result arrives on its own in a <system-reminder> when it finishes; TaskOutput (task_id: "${id}") reads it after that.`;
    }
    if (
        peekMonitorManager(sessionId)
            ?.list()
            .some((m) => m.id === id)
    ) {
        return `"${id}" is a monitor, not a file. Its outcome arrives on its own in a <system-reminder> when it fires.`;
    }
    return null;
};

// Read records no hash for an image: Edit and Write refuse binary anyway, and
// the model has seen the file it asked for.
const readImage = async (
    path: string,
    ctx: ToolContext,
): Promise<ToolResult<ImageToolValue> | null> => {
    if (!ctx.provider.capabilities.vision || !IMAGE_PATH.test(path)) return null;
    const prepared = await prepareImageFile(path, { dir: imageDir(ctx.projectId, ctx.sessionId) });
    if (!prepared.ok) {
        return { ok: false, error: `cannot read ${prettyPath(path, ctx.cwd)}: ${prepared.error}` };
    }
    const image = prepared.ref;
    const scaled =
        image.width !== image.originalWidth
            ? ` original="${image.originalWidth}x${image.originalHeight}"`
            : "";
    return {
        ok: true,
        value: {
            kind: "image",
            text: `<read path="${path}" image="${image.mediaType}" size="${image.width}x${image.height}"${scaled}>`,
            image,
        },
    };
};

const execute = async (
    rawArgs: unknown,
    ctx: ToolContext,
): Promise<ToolResult<string | ImageToolValue>> => {
    const v = validateArgs<ReadArgs>(rawArgs, ReadTool.schema);
    if (!v.ok) return v;
    const { offset = 0, limit = DEFAULT_LIMIT } = v.value;
    const path = toAbsolutePath(v.value.path, ctx.cwd);

    const file = Bun.file(path);
    if (!(await file.exists())) {
        const hint = await backgroundOutputHint(path, ctx.sessionId);
        return { ok: false, error: hint ?? (await notFoundMessage(path, ctx.cwd)) };
    }

    const image = await readImage(path, ctx);
    if (image) return image;

    const text = await file.text();
    if (isBinary(text)) {
        const kb = Math.max(1, Math.round(file.size / 1024));
        const why = IMAGE_PATH.test(path)
            ? "The active model provider does not receive images, so you cannot see this one."
            : "Read shows text and PNG, JPEG, GIF or WebP images only, not PDFs or archives. You cannot see this file.";
        return {
            ok: false,
            error: `cannot read ${prettyPath(path, ctx.cwd)}: binary file (${kb} KB). ${why} Ask the user to describe it, or convert it to text first.`,
        };
    }

    const allLines = text.split("\n");
    const start = offset < 0 ? Math.max(0, lineCount(allLines) + offset) : offset;
    const sliced = allLines.slice(start, start + limit);
    if (sliced.length === 0) {
        return {
            ok: false,
            error: `offset ${offset} is past the end of ${prettyPath(path, ctx.cwd)}, which has ${lineCount(allLines)} lines. A negative offset reads from the end: -50 is the last 50 lines.`,
        };
    }
    const numbered = sliced
        .map((line, i) => `${String(start + i + 1).padStart(6, " ")}\t${line}`)
        .join("\n");

    ctx.turnState.readFiles.set(path, { hash: hashContent(text) });

    const header = `<read path="${path}" lines="${allLines.length}" range="${start + 1}-${start + sliced.length}">`;
    const notes = await nestedNotesReminder(path, ctx);
    return { ok: true, value: `${header}\n${numbered}${notes}` };
};

export const ReadTool: Tool = {
    name: "Read",
    description:
        "Read a file from disk. Text comes back with line numbers. A PNG, JPEG, GIF or WebP image comes back as the image itself, which you see, when the active provider sends images (Anthropic, including the Claude subscription); elsewhere it is rejected with an error saying so. Other binary files (PDFs, archives) are rejected. With no offset/limit, returns the first 2000 lines — enough for most files in a single call. Use offset/limit only for files larger than that; a negative offset counts from the end (offset -50 reads the last 50 lines). A missing path comes back with the likeliest intended paths. `path` may be absolute, `~`-prefixed, or relative to the working directory.",
    annotations: { readOnlyHint: true },
    schema: {
        type: "object",
        required: ["path"],
        properties: {
            path: { type: "string" },
            offset: { type: "integer" },
            limit: { type: "integer" },
        },
    },
    execute,
};
