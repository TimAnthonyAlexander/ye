// When a typed space last reached stdin. Voice dictation reads its release off
// this rather than off Ink's input events: a busy event loop delays those, and
// a gap that is only the loop catching up would end the recording early.
let last = 0;

export const markSpace = (now: number = performance.now()): void => {
    last = now;
};

export const lastSpaceAt = (): number => last;
