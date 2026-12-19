import { readdir, stat } from "node:fs/promises";
import { basename, dirname, extname, join, relative } from "node:path";
import { prettyPath } from "../ui/path.ts";

const MAX_SUGGESTIONS = 3;

const isDirectory = async (path: string): Promise<boolean> => {
    try {
        return (await stat(path)).isDirectory();
    } catch {
        return false;
    }
};

const exists = async (path: string): Promise<boolean> => {
    try {
        await stat(path);
        return true;
    } catch {
        return false;
    }
};

// null means the folder does not exist; any other failure (permissions) is an
// empty listing, so the walk up stops there instead of blaming a folder that exists.
const listing = async (dir: string): Promise<readonly string[] | null> => {
    try {
        return await readdir(dir);
    } catch (e) {
        return (e as NodeJS.ErrnoException).code === "ENOENT" ? null : [];
    }
};

const canonical = (name: string): string =>
    name
        .normalize("NFC")
        .replace(/[\u00a0\u202f]/g, " ")
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201c\u201d]/g, '"')
        .replace(/[\u2010-\u2015]/g, "-");

const stem = (name: string): string => name.slice(0, name.length - extname(name).length) || name;

// Optimal string alignment: a swapped pair of letters ("raed") is one typo.
const editDistance = (a: string, b: string): number => {
    let before: number[] = [];
    let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        const current = [i];
        for (let j = 1; j <= b.length; j++) {
            let d = Math.min(
                previous[j]! + 1,
                current[j - 1]! + 1,
                previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
            );
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                d = Math.min(d, before[j - 2]! + 1);
            }
            current[j] = d;
        }
        before = previous;
        previous = current;
    }
    return previous[b.length]!;
};

// Ranks a folder's entries against a missing name: the same name in another case
// or a look-alike spelling (curly quote, no-break space), the same stem with
// another extension, one name containing the other, then a typo in the stem.
export const similarNames = (names: readonly string[], requested: string): string[] => {
    const name = requested.toLowerCase();
    const wanted = stem(name);
    const typos = wanted.length < 4 ? 0 : wanted.length < 6 ? 1 : 2;
    const tier = (candidate: string): number | undefined => {
        if (canonical(candidate) === canonical(name)) return 1;
        const found = stem(candidate);
        if (found === wanted) return 2;
        if (
            Math.min(found.length, wanted.length) >= 3 &&
            (candidate.includes(name) ||
                name.includes(candidate) ||
                found.includes(wanted) ||
                wanted.includes(found))
        ) {
            return 3;
        }
        // A folder can be huge, so skip the distance when the lengths alone rule out a typo.
        if (
            typos > 0 &&
            Math.abs(found.length - wanted.length) <= typos &&
            editDistance(found, wanted) <= typos
        ) {
            return 4;
        }
        return undefined;
    };
    return names
        .filter((entry) => entry !== requested)
        .flatMap((entry) => {
            const lower = entry.toLowerCase();
            const rank = tier(lower);
            return rank === undefined ? [] : [{ entry, rank, distance: editDistance(lower, name) }];
        })
        .sort(
            (a, b) => a.rank - b.rank || a.distance - b.distance || a.entry.localeCompare(b.entry),
        )
        .slice(0, MAX_SUGGESTIONS)
        .map((m) => m.entry);
};

const contains = (root: string, path: string): boolean => {
    const rel = relative(root, path);
    return rel !== "" && !rel.startsWith("..") && !rel.startsWith("/");
};

// A path written from the wrong root, such as /Users/me/src/a.ts while working
// in /Users/me/repo, usually means /Users/me/repo/src/a.ts.
const rerooted = async (path: string, cwd: string): Promise<string | null> => {
    if (contains(cwd, path) || !contains(dirname(cwd), path)) return null;
    const candidate = join(cwd, relative(dirname(cwd), path));
    return (await exists(candidate)) ? candidate : null;
};

const didYouMean = (paths: readonly string[], cwd: string): string[] => {
    const unique = [...new Set(paths)].slice(0, MAX_SUGGESTIONS);
    if (unique.length === 0) return [];
    return [
        `Did you mean ${unique.length === 1 ? "this" : "one of these"}?`,
        ...unique.map((p) => `  ${prettyPath(p, cwd)}`),
    ];
};

// The error for a path that is not a readable file, with what the model most
// likely meant, so a typo costs one call instead of a Glob hunt.
export const notFoundMessage = async (path: string, cwd: string): Promise<string> => {
    const shown = prettyPath(path, cwd);
    if (await isDirectory(path)) {
        return `${shown} is a directory, not a file. List it with Glob (e.g. pattern "*" with path "${shown}").`;
    }
    const moved = await rerooted(path, cwd);
    const head = [`file not found: ${shown}`];
    const folder = dirname(path);
    const entries = await listing(folder);
    if (entries !== null) {
        const near = similarNames(entries, basename(path)).map((e) => join(folder, e));
        return [...head, ...didYouMean([...(moved ? [moved] : []), ...near], cwd)].join("\n");
    }

    let child = folder;
    let parent = dirname(folder);
    while (parent !== child) {
        const found = await listing(parent);
        if (found !== null) {
            const rest = relative(child, path);
            const near = await Promise.all(
                similarNames(found, basename(child)).map(async (e) => {
                    const full = join(parent, e, rest);
                    return (await exists(full)) ? full : join(parent, e);
                }),
            );
            return [
                ...head,
                `The folder ${prettyPath(child, cwd)} does not exist. The nearest folder that does is ${prettyPath(parent, cwd)}.`,
                ...didYouMean([...(moved ? [moved] : []), ...near], cwd),
            ].join("\n");
        }
        child = parent;
        parent = dirname(parent);
    }
    return [...head, ...didYouMean(moved ? [moved] : [], cwd)].join("\n");
};
