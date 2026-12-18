import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { STT_DIR } from "../storage/paths.ts";
import {
    SPEECH_MODEL,
    VAD_URL,
    engineDir,
    fileBinary,
    micBinary,
    modelDir,
    modelUrl,
    speakBinary,
    speechModelDir,
    speechModelUrl,
    streamBinary,
    synthBinary,
    vadModel,
    type Engine,
    type VoiceModel,
} from "./catalogue.ts";

export const threadCount = (): number => Math.max(1, Math.min(4, cpus().length));

// The binaries find their libraries through an rpath on macOS; on Linux the
// library path is set as well, in case the build's rpath does not reach them.
export const engineEnv = (engine: Engine, root: string = STT_DIR): Record<string, string> => {
    const lib = join(engineDir(engine, root), "lib");
    const current = process.env.LD_LIBRARY_PATH;
    return process.platform === "linux"
        ? { LD_LIBRARY_PATH: current ? `${lib}:${current}` : lib }
        : {};
};

export const isEngineInstalled = (engine: Engine, root: string = STT_DIR): boolean =>
    existsSync(micBinary(engine, root)) &&
    existsSync(fileBinary(engine, root)) &&
    existsSync(streamBinary(engine, root)) &&
    existsSync(vadModel(root));

export const isModelInstalled = (model: VoiceModel, root: string = STT_DIR): boolean =>
    model.files.every((file) => existsSync(join(modelDir(model, root), file)));

export interface InstallOptions {
    readonly root?: string;
    readonly onProgress?: (line: string) => void;
    readonly fetchFn?: typeof fetch;
}

export type InstallResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

const mb = (bytes: number): string => `${Math.round(bytes / (1024 * 1024))} MB`;

const download = async (
    url: string,
    target: string,
    label: string,
    fetchFn: typeof fetch,
    progress: (line: string) => void,
): Promise<void> => {
    const response = await fetchFn(url);
    if (!response.ok || response.body === null) {
        throw new Error(`download of ${url} failed: HTTP ${response.status}`);
    }
    const total = Number(response.headers.get("content-length") ?? 0);
    const writer = Bun.file(target).writer();
    const reader = response.body.getReader();
    let received = 0;
    let reported = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            writer.write(value);
            received += value.byteLength;
            if (total > 0) {
                const quarter = Math.floor((received / total) * 4);
                if (quarter > reported) {
                    reported = quarter;
                    progress(`${label}: ${quarter * 25}% of ${mb(total)}`);
                }
            }
        }
    } finally {
        await writer.end();
    }
    if (total > 0 && received !== total) {
        throw new Error(`download of ${url} stopped at ${mb(received)} of ${mb(total)}`);
    }
};

const extract = async (archive: string, into: string): Promise<void> => {
    const proc = Bun.spawn({
        cmd: ["tar", "-xjf", archive, "-C", into],
        stdout: "ignore",
        stderr: "pipe",
    });
    const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    if (code !== 0) throw new Error(`tar exited ${code}: ${stderr.trim().slice(0, 500)}`);
};

// Unpacks into a staging directory first and moves the result into place, so
// an interrupted install never leaves a half-written directory behind under
// the final name.
const fetchArchive = async (
    url: string,
    name: string,
    parent: string,
    label: string,
    root: string,
    fetchFn: typeof fetch,
    progress: (line: string) => void,
): Promise<void> => {
    const staging = join(root, `.staging-${process.pid}`);
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    try {
        const file = join(staging, `${name}.tar.bz2`);
        await download(url, file, label, fetchFn, progress);
        progress(`${label}: unpacking`);
        await extract(file, staging);
        const unpacked = join(staging, name);
        if (!existsSync(unpacked)) throw new Error(`${name}.tar.bz2 did not contain ${name}/`);
        mkdirSync(parent, { recursive: true });
        const target = join(parent, name);
        rmSync(target, { recursive: true, force: true });
        renameSync(unpacked, target);
    } finally {
        rmSync(staging, { recursive: true, force: true });
    }
};

export const parseTranscript = (stdout: string): string =>
    stdout
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => {
            try {
                const parsed: unknown = JSON.parse(line);
                return typeof parsed === "object" &&
                    parsed !== null &&
                    "text" in parsed &&
                    typeof parsed.text === "string"
                    ? parsed.text.trim()
                    : "";
            } catch {
                return "";
            }
        })
        .filter((text) => text.length > 0)
        .join(" ");

export const transcribeFile = async (
    engine: Engine,
    model: VoiceModel,
    wav: string,
    root: string = STT_DIR,
): Promise<string> => {
    const proc = Bun.spawn({
        cmd: [
            fileBinary(engine, root),
            ...model.args(modelDir(model, root)),
            `--num-threads=${threadCount()}`,
            wav,
        ],
        env: { ...process.env, ...engineEnv(engine, root) },
        stdout: "pipe",
        stderr: "pipe",
    });
    const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
    ]);
    if (code !== 0) {
        const last = stderr.trim().split("\n").slice(-3).join("\n");
        throw new Error(`sherpa-onnx-offline exited ${code}: ${last}`);
    }
    return parseTranscript(stdout);
};

// Never called without the user's yes: /voice asks first.
export const installVoice = async (
    engine: Engine,
    model: VoiceModel,
    opts: InstallOptions = {},
): Promise<InstallResult> => {
    const root = opts.root ?? STT_DIR;
    const fetchFn = opts.fetchFn ?? fetch;
    const progress = opts.onProgress ?? (() => {});
    try {
        mkdirSync(root, { recursive: true });
        if (!existsSync(vadModel(root))) {
            const target = vadModel(root);
            mkdirSync(dirname(target), { recursive: true });
            const partial = `${target}.${process.pid}.part`;
            await download(VAD_URL, partial, "voice detector", fetchFn, progress);
            renameSync(partial, target);
        }
        if (!existsSync(streamBinary(engine, root)) || !existsSync(micBinary(engine, root))) {
            await fetchArchive(
                engine.url,
                engine.archive,
                join(root, "engine"),
                "engine",
                root,
                fetchFn,
                progress,
            );
            if (!isEngineInstalled(engine, root)) {
                return { ok: false, error: `the engine archive has no microphone program` };
            }
        }
        if (!isModelInstalled(model, root)) {
            await fetchArchive(
                modelUrl(model),
                model.archive,
                join(root, "models"),
                model.label,
                root,
                fetchFn,
                progress,
            );
            if (!isModelInstalled(model, root)) {
                return { ok: false, error: `${model.label} unpacked without its model files` };
            }
        }
        progress(`checking ${model.label} on its sample clip`);
        const text = await transcribeFile(
            engine,
            model,
            join(modelDir(model, root), model.testWav),
            root,
        );
        if (text.length === 0) {
            return { ok: false, error: `${model.label} transcribed its sample clip as nothing` };
        }
        progress(`heard: ${text}`);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
};

export const isSpeechEngineInstalled = (engine: Engine, root: string = STT_DIR): boolean =>
    existsSync(speakBinary(engine, root)) && existsSync(synthBinary(engine, root));

export const isSpeechInstalled = (engine: Engine, root: string = STT_DIR): boolean =>
    isSpeechEngineInstalled(engine, root) &&
    SPEECH_MODEL.files.every((file) => existsSync(join(speechModelDir(SPEECH_MODEL, root), file)));

const synthesizeCheck = async (engine: Engine, root: string): Promise<void> => {
    const wav = join(tmpdir(), `ye-speech-check-${process.pid}.wav`);
    try {
        const proc = Bun.spawn({
            cmd: [
                synthBinary(engine, root),
                ...SPEECH_MODEL.args(speechModelDir(SPEECH_MODEL, root)),
                "--lang=en",
                `--num-threads=${threadCount()}`,
                `--output-filename=${wav}`,
                "Ready.",
            ],
            env: { ...process.env, ...engineEnv(engine, root) },
            stdout: "ignore",
            stderr: "pipe",
        });
        const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
        if (code !== 0) {
            const last = stderr.trim().split("\n").slice(-3).join("\n");
            throw new Error(`sherpa-onnx-offline-tts exited ${code}: ${last}`);
        }
        // A WAV header alone is 44 bytes.
        if (!existsSync(wav) || Bun.file(wav).size <= 44) {
            throw new Error(`${SPEECH_MODEL.label} produced no audio`);
        }
    } finally {
        rmSync(wav, { force: true });
    }
};

// Never called without the user's yes: /voice-always speech asks first.
export const installSpeech = async (
    engine: Engine,
    opts: InstallOptions = {},
): Promise<InstallResult> => {
    const root = opts.root ?? STT_DIR;
    const fetchFn = opts.fetchFn ?? fetch;
    const progress = opts.onProgress ?? (() => {});
    try {
        mkdirSync(root, { recursive: true });
        if (!isSpeechEngineInstalled(engine, root)) {
            await fetchArchive(
                engine.url,
                engine.archive,
                join(root, "engine"),
                "speech engine",
                root,
                fetchFn,
                progress,
            );
            if (!isSpeechEngineInstalled(engine, root)) {
                return { ok: false, error: "the engine archive has no text-to-speech program" };
            }
        }
        if (!isSpeechInstalled(engine, root)) {
            await fetchArchive(
                speechModelUrl(SPEECH_MODEL),
                SPEECH_MODEL.archive,
                join(root, "speech"),
                SPEECH_MODEL.label,
                root,
                fetchFn,
                progress,
            );
            if (!isSpeechInstalled(engine, root)) {
                return {
                    ok: false,
                    error: `${SPEECH_MODEL.label} unpacked without its model files`,
                };
            }
        }
        progress(`checking ${SPEECH_MODEL.label} on a test sentence`);
        await synthesizeCheck(engine, root);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
};

export const uninstallVoice = (root: string = STT_DIR): void => {
    rmSync(root, { recursive: true, force: true });
};
