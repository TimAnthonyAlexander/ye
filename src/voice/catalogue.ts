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

// Cuts a file into phrases at pauses and decodes each: what the Transcribe tool
// runs, so an hour of audio never has to fit one decode.
export const fileVadBinary = (engine: Engine, root: string = STT_DIR): string =>
    join(engineDir(engine, root), "bin", "sherpa-onnx-vad-with-offline-asr");

// Spoken replies need the build with text-to-speech. Dictation keeps the
// smaller one it was installed with; on Linux arm64 they are the same archive.
const SPEECH_ENGINE_ARCHIVES: Readonly<Record<string, readonly [string, number]>> = {
    "darwin-arm64": ["osx-arm64-shared", 31],
    "darwin-x64": ["osx-x64-shared", 35],
    "linux-x64": ["linux-x64-shared", 44],
    "linux-arm64": ["linux-aarch64-shared-cpu", 42],
};

export const speechEngineFor = (
    platform: string = process.platform,
    arch: string = process.arch,
): Engine | null => {
    const entry = SPEECH_ENGINE_ARCHIVES[`${platform}-${arch}`];
    if (entry === undefined) return null;
    const archive = `sherpa-onnx-v${ENGINE_VERSION}-${entry[0]}`;
    return {
        archive,
        url: `${RELEASES}/v${ENGINE_VERSION}/${archive}.tar.bz2`,
        sizeMb: entry[1],
    };
};

export interface SpeechModel {
    readonly label: string;
    readonly archive: string;
    readonly sizeMb: number;
    readonly files: readonly string[];
    readonly languages: ReadonlySet<string>;
    readonly args: (dir: string) => readonly string[];
}

// Supertonic 3: one model for 31 languages, English and German among them.
export const SPEECH_MODEL: SpeechModel = {
    label: "Supertonic 3",
    archive: "sherpa-onnx-supertonic-3-tts-int8-2026-05-11",
    sizeMb: 123,
    files: [
        "duration_predictor.int8.onnx",
        "text_encoder.int8.onnx",
        "vector_estimator.int8.onnx",
        "vocoder.int8.onnx",
        "tts.json",
        "unicode_indexer.bin",
        "voice.bin",
    ],
    languages: new Set(
        "ar bg cs da de el en es et fi fr hi hr hu id it ja ko lt lv nl pl pt ro ru sk sl sv tr uk vi".split(
            " ",
        ),
    ),
    args: (dir) => [
        `--supertonic-duration-predictor=${join(dir, "duration_predictor.int8.onnx")}`,
        `--supertonic-text-encoder=${join(dir, "text_encoder.int8.onnx")}`,
        `--supertonic-vector-estimator=${join(dir, "vector_estimator.int8.onnx")}`,
        `--supertonic-vocoder=${join(dir, "vocoder.int8.onnx")}`,
        `--supertonic-tts-json=${join(dir, "tts.json")}`,
        `--supertonic-unicode-indexer=${join(dir, "unicode_indexer.bin")}`,
        `--supertonic-voice-style=${join(dir, "voice.bin")}`,
        "--sid=0",
    ],
};

export const speechModelUrl = (model: SpeechModel = SPEECH_MODEL): string =>
    `${RELEASES}/tts-models/${model.archive}.tar.bz2`;

export const speechModelDir = (model: SpeechModel = SPEECH_MODEL, root: string = STT_DIR): string =>
    join(root, "speech", model.archive);

// Plays the audio while it is still being generated.
export const speakBinary = (engine: Engine, root: string = STT_DIR): string =>
    join(engineDir(engine, root), "bin", "sherpa-onnx-offline-tts-play");

// Writes a file and plays nothing: what the install check runs.
export const synthBinary = (engine: Engine, root: string = STT_DIR): string =>
    join(engineDir(engine, root), "bin", "sherpa-onnx-offline-tts");

// Silero voice activity detection: cuts the live transcription at pauses.
export const VAD_URL = `${RELEASES}/asr-models/silero_vad.onnx`;

export const vadModel = (root: string = STT_DIR): string => join(root, "vad", "silero_vad.onnx");
