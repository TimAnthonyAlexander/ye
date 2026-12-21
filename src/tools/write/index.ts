import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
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

const mostlyCrlf = (text: string): boolean => {
    const crlf = text.split("\r\n").length - 1;
    return crlf > text.split("\n").length - 1 - crlf;
};

const isUtf8 = (bytes: Uint8Array): boolean => {
    try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        return true;
    } catch {
        return false;
    }
};

const execute = async (rawArgs: unknown, ctx: ToolContext): Promise<ToolResult<string>> => {
    const v = validateArgs<WriteArgs>(rawArgs, WriteTool.schema);
    if (!v.ok) return v;
    const path = toAbsolutePath(v.value.path, ctx.cwd);

    const file = Bun.file(path);
    const fileExists = await file.exists();
    let original: string | null = null;
    const content = v.value.content;
    let bom = false;
    let note: string | null = null;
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
        const bytes = await file.bytes();
        if (content.includes("\uFFFD") && !isUtf8(bytes)) {
            return {
                ok: false,
                error: `${display} is not valid UTF-8: Read showed its other bytes as \uFFFD, and writing them back would replace them for good. Leave the file as it is, or ask the user how to convert it.`,
            };
        }
        // Read shows no BOM, so it is kept unless the content brings its own.
        bom =
            bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf && !content.startsWith(BOM);
        if (mostlyCrlf(original) && !content.includes("\r") && content.includes("\n")) {
            note = "The file had CRLF line endings; it is now written with LF, as given.";
        }
    }

    await checkpointFile({
        projectId: ctx.projectId,
        sessionId: ctx.sessionId,
        turnIndex: ctx.turnIndex,
        path,
    });
    if (!fileExists) await mkdir(dirname(path), { recursive: true });
    await atomicWrite(path, bom ? BOM + content : content, { preserveMode: fileExists });
    // Once written, this counts as read for subsequent edits in the same turn.
    await recordFile(ctx.turnState, path, content.startsWith(BOM) ? content.slice(1) : content);

    const formatter = await runFormatter(path, content, ctx);
    const formatted = formatter.content;
    note = formatter.note ?? note;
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
        "Content is written exactly as given, line endings included; overwriting keeps the file's BOM. " +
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
