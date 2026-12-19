import { basename } from "node:path";
import { IMAGE_PATH } from "../../images/paste.ts";
import { imageDir, prepareImageFile } from "../../images/prepare.ts";
import type { ImageToolValue } from "../../images/types.ts";
import { collectNestedNotes } from "../../memory/index.ts";
import { peekMonitorManager } from "../../monitors/index.ts";
import { systemNote } from "../../pipeline/systemNote.ts";
import { peekBackgroundManager } from "../bash/background.ts";
import { prettyPath } from "../../ui/path.ts";
import { hashContent, recordFile } from "../fs.ts";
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

// About 50k tokens. Claude Code cut oversized results to fit and reverted it:
// the capped content cost far more than a short refusal that makes the model
// page or Grep. 2000 lines of ordinary code stay well under this.
const MAX_OUTPUT_CHARS = 200_000;

const kb = (chars: number): string => `${Math.round(chars / 1024)} KB`;

const tooLargeMessage = (
    display: string,
    lines: readonly string[],
    start: number,
    range: string,
    total: number,
    size: number,
): string => {
    let longest = 0;
    lines.forEach((line, i) => {
        if (line.length > (lines[longest]?.length ?? 0)) longest = i;
    });
    const longLine = lines[longest]?.length ?? 0;
    const over = `cannot read ${display}: lines ${range} are ${kb(size)}, over Read's ${kb(MAX_OUTPUT_CHARS)} limit for one result.`;
    if (longLine > MAX_OUTPUT_CHARS / 2) {
        return `${over} Line ${start + longest + 1} alone is ${kb(longLine)} (generated or minified?), so paging will not help: Grep for what you need instead.`;
    }
    return `${over} The file has ${total} lines: read fewer at a time with offset and limit, or Grep for what you need.`;
};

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
    return systemNote(
        `Nested project notes that apply to this file's directory and everything below it:\n\n${blocks}`,
    );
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
        return `"${id}" is a background subagent, not a file. Its result arrives on its own in a <system-note> when it finishes; TaskOutput (task_id: "${id}") reads it after that.`;
    }
    if (
        peekMonitorManager(sessionId)
            ?.list()
            .some((m) => m.id === id)
    ) {
        return `"${id}" is a monitor, not a file. Its outcome arrives on its own in a <system-note> when it fires.`;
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
    const { offset = 1, limit = DEFAULT_LIMIT } = v.value;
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

    const display = prettyPath(path, ctx.cwd);
    if (limit < 1) return { ok: false, error: "limit must be at least 1" };
    const allLines = text.split("\n");
    const total = lineCount(allLines);
    const start = offset < 0 ? Math.max(0, total + offset) : Math.max(0, offset - 1);
    const sliced = allLines.slice(start, Math.min(total, start + limit));
    if (sliced.length === 0) {
        return {
            ok: false,
            error: `offset ${offset} is past the end of ${display}, which has ${total} lines. A negative offset reads from the end: -50 is the last 50 lines.`,
        };
    }
    const range = `${start + 1}-${start + sliced.length}`;
    const numbered = sliced.map((line, i) => `${start + i + 1}\t${line}`).join("\n");
    if (numbered.length > MAX_OUTPUT_CHARS) {
        // The size the limit was measured on, line numbers included: without
        // them the message could name a size under the limit it refused.
        return {
            ok: false,
            error: tooLargeMessage(display, sliced, start, range, total, numbered.length),
        };
    }

    const header = `<read path="${path}" lines="${total}" range="${range}">`;
    const hash = hashContent(text);
    const before = ctx.turnState.readFiles.get(path);
    if (
        before?.shown !== undefined &&
        before.hash === hash &&
        before.shown.offset === offset &&
        before.shown.limit === limit &&
        (ctx.history ?? []).some((m) => m.role === "tool" && m.content === before.shown?.result)
    ) {
        return {
            ok: true,
            value: `<read path="${path}" lines="${total}" range="${range}" unchanged="true">\nThe file is unchanged since your last Read of these lines, and that result is still in the conversation above. Refer to it instead of reading again.`,
        };
    }

    const notes = await nestedNotesReminder(path, ctx);
    const value = `${header}\n${numbered}${notes}`;
    await recordFile(ctx.turnState, path, text, { offset, limit, result: value });
    return { ok: true, value };
};

export const ReadTool: Tool = {
    name: "Read",
    description:
        "Read a file from disk. Text comes back with line numbers. A PNG, JPEG, GIF or WebP image comes back as the image itself, which you see, when the active provider sends images (Anthropic, including the Claude subscription); elsewhere it is rejected with an error saying so. Other binary files (PDFs, archives) are rejected. With no offset/limit, returns the first 2000 lines — enough for most files in a single call. Use offset/limit only for files larger than that. offset is the line number to start at, as numbered in the output; a negative offset counts from the end (offset -50 reads the last 50 lines). A result over 195 KB is refused with the file's size, so read fewer lines or Grep. A missing path comes back with the likeliest intended paths. `path` may be absolute, `~`-prefixed, or relative to the working directory.",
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
