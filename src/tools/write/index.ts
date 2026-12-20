import { countLineChanges } from "../../diff/lineOps.ts";
import { checkpointFile } from "../../storage/index.ts";
import { prettyPath } from "../../ui/path.ts";
import { runFormatter } from "../format.ts";
import { atomicWrite, hashContent, recordFile } from "../fs.ts";
import { toAbsolutePath } from "../paths.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";

interface WriteArgs {
    readonly path: string;
    readonly content: string;
}

const attr = (value: string): string => value.replaceAll('"', "&quot;");

// A header like Edit's `<edit …>`. `added` and `removed`, absent for a new
// file, are what the transcript's `+N −M` shows.
const writeResult = (fields: {
    readonly path: string;
    readonly created: boolean;
    readonly lines: number;
    readonly bytes: number;
    readonly added?: number;
    readonly removed?: number;
    readonly note: string | null;
}): string => {
    const counts =
        fields.added === undefined
            ? ""
            : ` added="${fields.added}" removed="${fields.removed ?? 0}"`;
    const header = `<write path="${attr(fields.path)}" created="${fields.created}" lines="${fields.lines}" bytes="${fields.bytes}"${counts}>`;
    return fields.note === null ? header : `${header}\n<feedback>\n- ${fields.note}\n</feedback>`;
};

const BOM = "\uFEFF";

// Read shows a file split on \n and without its BOM, so content written back
// in that form would quietly convert a CRLF file to LF and drop the BOM. A
// file overwritten keeps both, as Edit does. Content that already carries \r
// is written as given: the model is setting the endings itself.
const keepLineEndings = (original: string, content: string): string => {
    if (content.includes("\r")) return content;
    const crlf = original.split("\r\n").length - 1;
    const lf = original.split("\n").length - 1 - crlf;
    return crlf > lf ? content.replaceAll("\n", "\r\n") : content;
};

const execute = async (rawArgs: unknown, ctx: ToolContext): Promise<ToolResult<string>> => {
    const v = validateArgs<WriteArgs>(rawArgs, WriteTool.schema);
    if (!v.ok) return v;
    const path = toAbsolutePath(v.value.path, ctx.cwd);

    const file = Bun.file(path);
    const fileExists = await file.exists();
    let original: string | null = null;
    let content = v.value.content;
    let bom = false;
    if (fileExists) {
        const display = prettyPath(path, ctx.cwd);
        const entry = ctx.turnState.readFiles.get(path);
        if (!entry) {
            return {
                ok: false,
                error: `Read ${display} before overwriting it.`,
            };
        }
        original = await file.text();
        if (hashContent(original) !== entry.hash) {
            return {
                ok: false,
                error: `${display} has been modified since you last Read it. Re-Read the file before overwriting.`,
            };
        }
        const head = await file.slice(0, 3).bytes();
        bom = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf;
        content = keepLineEndings(original, content);
    }

    await checkpointFile({
        projectId: ctx.projectId,
        sessionId: ctx.sessionId,
        turnIndex: ctx.turnIndex,
        path,
    });
    await atomicWrite(path, bom ? BOM + content : content, { preserveMode: fileExists });
    // Once written, this counts as read for subsequent edits in the same turn.
    await recordFile(ctx.turnState, path, content);

    const { content: formatted, note } = await runFormatter(path, content, ctx);
    const written = formatted ?? content;
    const bytes = Buffer.byteLength(written, "utf8");
    const counts = original === null ? {} : countLineChanges(original, written);
    const lines = written.length === 0 ? 0 : written.replace(/\n$/, "").split("\n").length;
    return {
        ok: true,
        value: writeResult({
            path: prettyPath(path, ctx.cwd),
            created: !fileExists,
            lines,
            bytes,
            ...counts,
            note,
        }),
    };
};

export const WriteTool: Tool = {
    name: "Write",
    description:
        "Create or overwrite a file. If the file already exists, prior Read in the same session is required. " +
        "Drift since the last Read (external modification) rejects the call. " +
        "Overwriting keeps the file's BOM and its CRLF line endings: write line breaks as \\n. " +
        "One reply holds about 32,000 tokens including your thinking, and a call cut off at that limit is lost whole. " +
        "Write a file over about 30 KB in parts: Write the first part, then append the rest with Edit calls.",
    annotations: { readOnlyHint: false },
    schema: {
        type: "object",
        required: ["path", "content"],
        properties: {
            path: { type: "string" },
            content: { type: "string" },
        },
    },
    execute,
};
