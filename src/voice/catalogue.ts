import { join } from "node:path";
import { STT_DIR } from "../storage/paths.ts";

const ENGINE_VERSION = "2.0.4";
const RELEASES = "https://github.com/k2-fsa/sherpa-onnx/releases/download";

export interface Engine {
    // The archive's name, which is also the directory it unpacks to.
    readonly archive: string;
    readonly url: string;
    readonly sizeMb: number;
}

// Windows is left out: its sherpa-onnx build has no microphone program, and
// that program is what records.
const ENGINE_ARCHIVES: Readonly<Record<string, readonly [string, number]>> = {
    "darwin-arm64": ["osx-arm64-shared-no-tts", 30],
    "darwin-x64": ["osx-x64-shared-no-tts", 34],
    "linux-x64": ["linux-x64-shared-no-tts", 42],
    "linux-arm64": ["linux-aarch64-shared-cpu", 44],
};

export const engineFor = (
    platform: string = process.platform,
    arch: string = process.arch,
): Engine | null => {
    const entry = ENGINE_ARCHIVES[`${platform}-${arch}`];
    if (entry === undefined) return null;
    const archive = `sherpa-onnx-v${ENGINE_VERSION}-${entry[0]}`;
    return {
        archive,
        url: `${RELEASES}/v${ENGINE_VERSION}/${archive}.tar.bz2`,
        sizeMb: entry[1],
    };
};

export interface VoiceModel {
    readonly id: string;
    readonly label: string;
    readonly pros: readonly string[];
    readonly cons: readonly string[];
    readonly archive: string;
    readonly sizeMb: number;
    // Files the model needs, relative to its directory; an install missing one
    // is not an install.
    readonly files: readonly string[];
    // A clip shipped with the model, transcribed once to verify the install.
    readonly testWav: string;
    // Fast enough to re-decode the speech so far every 0.2s, which is what
    // shows the words while Space is held. Whisper turbo is not.
    readonly streams: boolean;
    readonly args: (dir: string) => readonly string[];
}

export const VOICE_MODELS: readonly VoiceModel[] = [
    {
        id: "parakeet",
        label: "Parakeet TDT 0.6B v3",
        pros: ["live preview", "best accuracy", "fast"],
        cons: ["25 European languages only"],
        archive: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
        sizeMb: 488,
        files: ["tokens.txt", "encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx"],
        testWav: "test_wavs/en.wav",
        streams: true,
        args: (dir) => [
            `--tokens=${join(dir, "tokens.txt")}`,
            `--encoder=${join(dir, "encoder.int8.onnx")}`,
            `--decoder=${join(dir, "decoder.int8.onnx")}`,
            `--joiner=${join(dir, "joiner.int8.onnx")}`,
            "--model-type=nemo_transducer",
        ],
    },
    {
        id: "whisper-turbo",
        label: "Whisper large-v3-turbo",
        pros: ["99 languages"],
        cons: ["no live preview", "slower"],
        archive: "sherpa-onnx-whisper-turbo",
        sizeMb: 564,
        files: ["turbo-tokens.txt", "turbo-encoder.int8.onnx", "turbo-decoder.int8.onnx"],
        testWav: "test_wavs/0.wav",
        streams: false,
        args: (dir) => [
            `--tokens=${join(dir, "turbo-tokens.txt")}`,
            `--whisper-encoder=${join(dir, "turbo-encoder.int8.onnx")}`,
            `--whisper-decoder=${join(dir, "turbo-decoder.int8.onnx")}`,
        ],
    },
    {
        id: "moonshine",
        label: "Moonshine base",
        pros: ["live preview", "fastest", "smallest"],
        cons: ["English only"],
        archive: "sherpa-onnx-moonshine-base-en-quantized-2026-02-27",
        sizeMb: 111,
        files: ["tokens.txt", "encoder_model.ort", "decoder_model_merged.ort"],
        testWav: "test_wavs/0.wav",
        streams: true,
        args: (dir) => [
            `--tokens=${join(dir, "tokens.txt")}`,
            `--moonshine-encoder=${join(dir, "encoder_model.ort")}`,
            `--moonshine-merged-decoder=${join(dir, "decoder_model_merged.ort")}`,
        ],
    },
];

export const DEFAULT_VOICE_MODEL = "parakeet";

export const modelFor = (id: string): VoiceModel | undefined =>
    VOICE_MODELS.find((model) => model.id === id);

export const modelUrl = (model: VoiceModel): string =>
    `${RELEASES}/asr-models/${model.archive}.tar.bz2`;

export const engineDir = (engine: Engine, root: string = STT_DIR): string =>
    join(root, "engine", engine.archive);

export const modelDir = (model: VoiceModel, root: string = STT_DIR): string =>
    join(root, "models", model.archive);

export const micBinary = (engine: Engine, root: string = STT_DIR): string =>
    join(engineDir(engine, root), "bin", "sherpa-onnx-microphone-offline");

export const fileBinary = (engine: Engine, root: string = STT_DIR): string =>
    join(engineDir(engine, root), "bin", "sherpa-onnx-offline");

export const streamBinary = (engine: Engine, root: string = STT_DIR): string =>
    join(engineDir(engine, root), "bin", "sherpa-onnx-vad-microphone-simulated-streaming-asr");

// Silero voice activity detection: cuts the live transcription at pauses.
export const VAD_URL = `${RELEASES}/asr-models/silero_vad.onnx`;

export const vadModel = (root: string = STT_DIR): string => join(root, "vad", "silero_vad.onnx");
