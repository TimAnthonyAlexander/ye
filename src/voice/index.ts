import type { Config } from "../config/index.ts";
import { STT_DIR } from "../storage/paths.ts";
import { DEFAULT_VOICE_MODEL, engineFor, modelFor, type VoiceModel } from "./catalogue.ts";
import { isEngineInstalled, isModelInstalled } from "./install.ts";
import { sessionCommand, type SessionCommand } from "./session.ts";
import { wakeSettings, type WakeSettings } from "./wake.ts";

export interface VoiceSetup {
    readonly model: VoiceModel;
    readonly command: SessionCommand;
    // Set while /voice-always is on and the model streams: listening for the
    // wake phrase all the time.
    readonly always: WakeSettings | null;
}

export const configuredModel = (config: Config): VoiceModel =>
    modelFor(config.voice?.model ?? DEFAULT_VOICE_MODEL) ?? modelFor(DEFAULT_VOICE_MODEL)!;

// Null unless dictation is switched on and its engine and model are on disk.
export const resolveVoice = (config: Config, root: string = STT_DIR): VoiceSetup | null => {
    if (config.voice?.enabled !== true) return null;
    const engine = engineFor();
    if (engine === null || !isEngineInstalled(engine, root)) return null;
    const model = configuredModel(config);
    if (!isModelInstalled(model, root)) return null;
    return {
        model,
        command: sessionCommand(engine, model, root),
        always: config.voice.always === true && model.streams ? wakeSettings(config.voice) : null,
    };
};
