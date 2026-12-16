// A file dragged into the terminal, or copied in Finder and pasted, arrives as
// its path: shell-escaped (`Screenshot\ 2026-12-16\ at\ 1.12.43 PM.png`) or
// quoted, several of them space- or newline-separated. Each one naming an image
// is replaced by an `[Image #N]` tag; everything else in the paste is kept.

export const IMAGE_PATH = /\.(png|jpe?g|gif|webp)$/i;

// macOS hands out the floating screenshot thumbnail's file from a temporary
// folder it deletes moments later, so a path matching this may already be gone
// while the same image is still on the clipboard.
const TEMP_SCREENSHOT = /\/TemporaryItems\/.*screencaptureui.*\/Screenshot/i;

export const isTempScreenshot = (path: string): boolean => TEMP_SCREENSHOT.test(path);

export const imageTag = (n: number): string => `[Image #${n}]`;

export const tagsIn = (text: string): readonly number[] =>
    [...text.matchAll(/\[Image #(\d+)\]/g)].map((m) => Number(m[1]));

const unquote = (s: string): string =>
    s.length >= 2 && (s[0] === '"' || s[0] === "'") && s[s.length - 1] === s[0]
        ? s.slice(1, -1)
        : s;

// `\\` stays one backslash; any other `\x` is a shell escape for `x`. Windows
// paths are left alone: there a backslash is the separator.
const unescape = (s: string): string =>
    process.platform === "win32" ? s : s.replace(/\\(.)/g, "$1");

export const asImagePath = (token: string): string | null => {
    const cleaned = unescape(unquote(token.trim()));
    return IMAGE_PATH.test(cleaned) ? cleaned : null;
};

// Splits on newlines and on a space that opens another absolute path, which is
// how a multi-file drag arrives. A space inside a path is escaped, so it never
// splits one.
const SEPARATOR = /(\n| (?=\/|~\/|[A-Za-z]:\\))/;

// `resolve` turns an image path into the text that replaces it, or null to keep
// the path as typed (a file that does not exist, say). Returns null when the
// paste named no image at all, so the caller inserts it untouched. A paste that
// ends in a tag gets a space after it, so typing can go on straight away.
export const replaceImagePaths = (
    text: string,
    resolve: (path: string) => string | null,
): string | null => {
    const parts = text.split(SEPARATOR);
    let replaced = false;
    let endsInTag = false;
    const out = parts.map((part, i) => {
        if (i % 2 === 1) return part;
        endsInTag = false;
        const path = asImagePath(part);
        if (path === null) return part;
        const tag = resolve(path);
        if (tag === null) return part;
        replaced = true;
        endsInTag = true;
        return tag;
    });
    if (!replaced) return null;
    return out.join("") + (endsInTag ? " " : "");
};

// Where the `[Image #N]` tag ending exactly at `cursor` starts, or null when
// the text before the cursor does not end in one. Backspace on a tag's `]`
// takes the whole tag.
export const tagStartBefore = (text: string, cursor: number): number | null => {
    const m = /\[Image #\d+\]$/.exec(text.slice(0, cursor));
    return m === null ? null : m.index;
};
