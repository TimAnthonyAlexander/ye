import { stat } from "node:fs/promises";
import { join } from "node:path";
import { getToolOutputDir } from "../../storage/paths.ts";
import { prepareAudio } from "../../voice/audioFile.ts";
import { VOICE_MODELS } from "../../voice/catalogue.ts";
import { ensureTranscriber } from "../../voice/ensure.ts";
import { engineEnv } from "../../voice/install.ts";
import {
    clock,
    formatTranscript,
    runTranscription,
    transcribeCommand,
} from "../../voice/transcribe.ts";
import { OutputCapture } from "../bash/capture.ts";
import { toAbsolutePath } from "../paths.ts";
import type { Tool, ToolContext, ToolResult } from "../types.ts";
import { validateArgs } from "../validate.ts";

interface TranscribeArgs {
    readonly path: string;
    readonly language?: string;
    readonly timestamps?: boolean;
    readonly model?: string;
}

const given = (value: string | undefined): string | undefined =>
    value === undefined || value.trim() === "" ? undefined : value.trim().toLowerCase();

const execute = async (rawArgs: unknown, ctx: ToolContext): Promise<ToolResult<string>> => {
    const v = validateArgs<TranscribeArgs>(rawArgs, TranscribeTool.schema);
    if (!v.ok) return v;
    const path = toAbsolutePath(v.value.path, ctx.cwd);
    const info = await stat(path).catch(() => null);
    if (info === null) return { ok: false, error: `file not found: ${path}` };
    if (!info.isFile()) return { ok: false, error: `not a file: ${path}` };

    const progress = (line: string): void => ctx.emitProgress?.([line]);
    const ready = await ensureTranscriber({
        ...(ctx.ask !== undefined ? { ask: ctx.ask } : {}),
        progress,
        ...(given(v.value.model) !== undefined ? { requested: given(v.value.model)! } : {}),
        ...(ctx.config.voice?.model !== undefined ? { configured: ctx.config.voice.model } : {}),
    });
    if (!ready.ok) return ready;
    const { engine, model } = ready.value;

    progress("reading the audio");
    const audio = await prepareAudio(path, ctx.signal);
    if ("error" in audio) return { ok: false, error: audio.error };
    try {
        const total = audio.seconds === null ? "" : ` of ${clock(audio.seconds)}`;
        progress(
            `transcribing ${audio.seconds === null ? "" : `${clock(audio.seconds)} of audio `}with ${model.label}`,
        );
        const result = await runTranscription(
            transcribeCommand(engine, model, audio.wav, given(v.value.language)),
            engineEnv(engine),
            ctx.signal,
            (segment) => progress(`transcribed ${clock(segment.end)}${total}`),
        );
        if (!result.ok) return result;

        const seconds = audio.seconds ?? result.segments.at(-1)?.end ?? 0;
        const header = `<transcribe path="${path}" audio="${clock(seconds)}" model="${model.label}" segments="${result.segments.length}">`;
        if (result.segments.length === 0) {
            return { ok: true, value: `${header}\n(no speech heard)\n</transcribe>` };
        }
        const capture = new OutputCapture(
            join(getToolOutputDir(ctx.projectId), `${Date.now()}-${process.pid}-transcript.txt`),
        );
        capture.push(
            new TextEncoder().encode(
                formatTranscript(result.segments, v.value.timestamps !== false),
            ),
        );
        capture.finish();
        return { ok: true, value: `${header}\n${capture.render()}\n</transcribe>` };
    } finally {
        audio.cleanup();
    }
};

export const TranscribeTool: Tool<TranscribeArgs, string> = {
    name: "Transcribe",
    description: [
        "Transcribes speech in a local audio or video file (wav, mp3, m4a, ogg, flac, mp4, mov, mkv, webm, …) to text, on this machine. Video and non-WAV audio need ffmpeg.",
        "Returns one line per phrase, each with its start time ([m:ss]) unless timestamps is false. A long transcript is cut in the middle and saved whole to a file you can Grep or Read.",
        "The first call may ask the user to approve a one-time model download; if they decline, do not call it again unless they ask.",
        `model: ${VOICE_MODELS.map((m) => `"${m.id}" (${[...m.pros, ...m.cons].join(", ")})`).join("; ")}. Leave it empty for the model already installed, which is usually right; pick whisper-turbo for languages outside Europe.`,
        'language: an ISO 639-1 code such as "ja", used only by whisper-turbo; empty detects it.',
    ].join("\n"),
    schema: {
        type: "object",
        required: ["path"],
        properties: {
            path: { type: "string", description: "The audio or video file" },
            language: {
                type: "string",
                description: "ISO 639-1 code for whisper-turbo, or empty to detect",
            },
            timestamps: {
                type: "boolean",
                description: "Start time before each phrase (default true)",
            },
            model: {
                type: "string",
                description: "parakeet, whisper-turbo or moonshine; empty for the installed one",
            },
        },
    },
    // Runs programs and may download a model, so it is gated like Bash.
    annotations: { readOnlyHint: false },
    execute,
};
