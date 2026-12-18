// Spoken-replies mode: while on, every hands-free message gets its reply read
// aloud, as if the talk phrase had been said. Set by the SpokenReplies tool,
// off by default, dropped by /clear.
let on = false;
// The tool is only offered while hands-free voice and speech are set up.
let available = false;
const listeners = new Set<() => void>();

export const isSpokenModeOn = (): boolean => on;

export const setSpokenMode = (next: boolean): void => {
    if (next === on) return;
    on = next;
    for (const listener of listeners) listener();
};

export const onSpokenModeChange = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

export const spokenModeAvailable = (): boolean => available;

export const setSpokenModeAvailable = (next: boolean): void => {
    available = next;
    if (!next) setSpokenMode(false);
};
