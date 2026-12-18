// Words the transcription keeps getting wrong, as `heard=meant` pairs separated
// by commas. "yay" is how every model spells the name Ye.
export const DEFAULT_REPLACEMENTS = "yay=Ye";

export interface Replacement {
    readonly pattern: RegExp;
    readonly to: string;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const parseReplacements = (text: string | undefined): readonly Replacement[] =>
    (text ?? DEFAULT_REPLACEMENTS).split(",").flatMap((pair) => {
        const at = pair.indexOf("=");
        if (at < 0) return [];
        const from = pair.slice(0, at).trim();
        const to = pair.slice(at + 1).trim();
        if (from.length === 0 || to.length === 0) return [];
        const words = from.split(/\s+/).map(escape).join("\\s+");
        return [
            { pattern: new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, "giu"), to },
        ];
    });

// A transcript of one word is left alone: "Yay!" on its own is a cheer, not
// the program's name.
export const applyReplacements = (text: string, replacements: readonly Replacement[]): string => {
    const words = text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));
    if (words.length <= 1) return text;
    return replacements.reduce((out, { pattern, to }) => out.replace(pattern, () => to), text);
};
