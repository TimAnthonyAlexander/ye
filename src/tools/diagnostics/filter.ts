import { isAbsolute, relative, resolve } from "node:path";

// Checkers spell paths differently: absolute (eslint), cwd-relative (tsc), or
// "./"-prefixed. Carrying both the absolute and the cwd-relative spelling of
// each requested path covers all three as substring matches.
export const pathNeedles = (paths: readonly string[], cwd: string): readonly string[] => {
    const needles: string[] = [];
    for (const p of paths) {
        const abs = isAbsolute(p) ? p : resolve(cwd, p);
        needles.push(abs);
        const rel = relative(cwd, abs);
        if (rel.length > 0 && !rel.startsWith("..")) needles.push(rel);
    }
    return needles;
};

// What a package manager prints around a script: bun's `$ tsc --noEmit` and
// `error: script "x" exited with code 2`, npm's and pnpm's `> pkg@1.0 lint` and
// `> eslint .`, yarn's `yarn run v1.22` and `Done in 3.1s.`. None of it is a
// diagnostic, and counted as one it reported a clean check as having output
// about other files.
const RUNNER_NOISE = [
    /^\$ /,
    /^error: script ".*" exited with code \d+$/,
    /^> /,
    /^yarn run v[\d.]+$/,
    /^Done in [\d.]+m?s\.$/,
];

export const stripRunnerNoise = (output: string): string =>
    output
        .split("\n")
        .filter((l) => !RUNNER_NOISE.some((re) => re.test(l)))
        .join("\n")
        .trim();

// Indented lines (code frames, eslint's per-file message blocks) name no path
// of their own, so they inherit the keep/drop decision of the line above them.
export const filterByPaths = (output: string, needles: readonly string[]): string => {
    const kept: string[] = [];
    let keeping = false;
    for (const line of output.split("\n")) {
        const isContinuation = line.trim().length > 0 && /^\s/.test(line);
        if (!isContinuation) keeping = needles.some((n) => line.includes(n));
        if (keeping) kept.push(line);
    }
    return kept.join("\n");
};
