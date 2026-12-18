// Spoken-replies mode: while on, every hands-free message gets its reply read
// aloud, as if the talk phrase had been said. The SpokenReplies tool sets it for
// the session (dropped by /clear); SpokenRepliesAlways saves it to the config as
// voice.speakReplies, on until that tool turns it off.
let session = false;
let saved = false;
// The tools are only offered while hands-free voice and speech are set up.
let available = false;
let saver: ((on: boolean) => Promise<void>) | null = null;
const listeners = new Set<() => void>();

export const isSpokenModeOn = (): boolean => available && (session || saved);

const change = (apply: () => void): void => {
    const before = isSpokenModeOn();
    apply();
    if (isSpokenModeOn() !== before) for (const listener of listeners) listener();
};

export const setSpokenMode = (next: boolean): void => {
    change(() => {
        session = next;
    });
};

export const isSpokenModeSaved = (): boolean => saved;

// Mirrors voice.speakReplies whenever the config is (re)loaded.
export const setSpokenModeSaved = (next: boolean): void => {
    change(() => {
        saved = next;
    });
};

export const setSpokenModeSaver = (next: ((on: boolean) => Promise<void>) | null): void => {
    saver = next;
};

// Writes voice.speakReplies through the app, which reloads the config and so
// calls setSpokenModeSaved. False when nothing can write the config.
export const saveSpokenMode = async (on: boolean): Promise<boolean> => {
    if (saver === null) return false;
    await saver(on);
    return true;
};

export const onSpokenModeChange = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

export const spokenModeAvailable = (): boolean => available;

export const setSpokenModeAvailable = (next: boolean): void => {
    change(() => {
        available = next;
        if (!next) session = false;
    });
};
