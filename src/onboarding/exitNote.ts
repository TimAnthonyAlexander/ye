// A line for the shell after Ye leaves the alternate screen; anything drawn
// before that is thrown away with it.
let note: string | null = null;

export const setExitNote = (text: string): void => {
    note = text;
};

export const takeExitNote = (): string | null => {
    const text = note;
    note = null;
    return text;
};
