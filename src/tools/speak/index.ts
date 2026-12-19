import { existsSync } from "node:fs";
import { extname } from "node:path";
import { findFfmpeg } from "../../voice/audioFile.ts";
import { SPEECH_MODEL } from "../../voice/catalogue.ts";
import { ensureSpeaker } from "../../voice/ensure.ts";
import { SPEAK_FORMATS, synthesizeToFile } from "../../voice/synthesize.ts";
import { toAbsolutePath } from "../paths.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";

interface SpeakArgs {
    readonly text: string;
    readonly path: string;
    readonly language?: string;
    readonly speed?: number;
    readonly overwrite?: boolean;
}

// About 25 minutes of speech: the text goes to the model as one argument.
export const MAX_SPEAK_CHARS = 20_000;

const quote = (path: string): string => `"${path.replace(/(["\\$`])/g, "\\$1")}"`;

export const playCommand = (path: string, platform: string = process.platform): string => {
    if (platform === "darwin") return `afplay ${quote(path)}`;
    return [".wav", ".flac", ".ogg"].includes(extname(path).toLowerCase())
        ? `paplay ${quote(path)}`
        : `ffplay -nodisp -autoexit -loglevel error ${quote(path)}`;
};

const execute = async (rawArgs: unknown, ctx: ToolContext): Promise<ToolResult<string>> => {
    const v = validateArgs<SpeakArgs>(rawArgs, SpeakTool.schema);
    if (!v.ok) return v;
    const text = v.value.text.trim();
    if (text.length === 0) return { ok: false, error: "text is empty" };
    if (text.length > MAX_SPEAK_CHARS) {
        return {
            ok: false,
            error: `text is ${text.length} chars; the limit is ${MAX_SPEAK_CHARS}. Split it over several files.`,
        };
    }
    const path = toAbsolutePath(v.value.path, ctx.cwd);
    const ext = extname(path).toLowerCase();
    if (!SPEAK_FORMATS.includes(ext)) {
        return {
            ok: false,
            error: `path must end in one of ${SPEAK_FORMATS.join(", ")} (got "${ext || "no extension"}")`,
        };
    }
    if (existsSync(path) && v.value.overwrite !== true) {
        return {
            ok: false,
            error: `${path} already exists; pass overwrite: true to replace it, or pick another path`,
        };
    }
    const lang = v.value.language?.trim().toLowerCase() || "en";
    if (!SPEECH_MODEL.languages.has(lang)) {
        return {
            ok: false,
            error: `language "${lang}" is not spoken by ${SPEECH_MODEL.label}; use one of ${[...SPEECH_MODEL.languages].join(", ")}`,
        };
    }
    const speed = v.value.speed === undefined || v.value.speed <= 0 ? 1 : v.value.speed;
    if (speed < 0.5 || speed > 2) {
        return { ok: false, error: "speed must be between 0.5 and 2 (1 is normal)" };
    }

    const progress = (line: string): void => ctx.emitProgress?.([line]);
    const ready = await ensureSpeaker({
        ...(ctx.ask !== undefined ? { ask: ctx.ask } : {}),
        progress,
    });
    if (!ready.ok) return ready;

    progress(`speaking ${text.length} chars`);
    const result = await synthesizeToFile({
        engine: ready.value,
        text,
        lang,
        speed,
        out: path,
        signal: ctx.signal,
        ffmpeg: findFfmpeg(),
    });
    if (!result.ok) return result;
    const length = result.seconds === null ? "" : ` · ${result.seconds.toFixed(1)}s of speech`;
    return {
        ok: true,
        value: `wrote ${path}${length}\nTo play it: ${playCommand(path)}`,
    };
};

export const SpeakTool: Tool<SpeakArgs, string> = {
    name: "Speak",
    description: [
        `Turns text into speech and writes it to an audio file, on this machine (${SPEECH_MODEL.label}). The extension picks the format: ${SPEAK_FORMATS.join(", ")}; anything but .wav needs ffmpeg.`,
        "Use it when the user asks for audio: a voiceover, a spoken sample, a test fixture, or to say something out loud. To say it out loud, write a .wav and play it with the command the result gives you, through Bash.",
        "Write the text as it should be spoken: no markdown, spell out symbols and abbreviations that read badly aloud.",
        "The first call may ask the user to approve a one-time model download; if they decline, do not call it again unless they ask.",
    ].join("\n"),
    schema: {
        type: "object",
        required: ["text", "path"],
        properties: {
            text: { type: "string", description: "What to say" },
            path: { type: "string", description: "The audio file to write" },
            language: {
                type: "string",
                description: `ISO 639-1 code of the text's language (default en): ${[...SPEECH_MODEL.languages].join(", ")}`,
            },
            speed: {
                type: "number",
                description: "0.5 to 2; 1 (or 0) is normal speed",
            },
            overwrite: {
                type: "boolean",
                description: "Replace the file if it exists (default false)",
            },
        },
    },
    annotations: { readOnlyHint: false },
    execute,
};
