import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { $ } from "bun";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../config/index.ts";
import { gitStatusNote, parseBranchHeader } from "./gitStatus.ts";
import type { SessionState } from "./state.ts";

// What turn.ts does with the note, minus recording it.
const injectGitStatus = async (
    state: SessionState,
    config: Config,
    firstTurn: boolean,
): Promise<void> => {
    const note = await gitStatusNote(state, config, firstTurn);
    if (note !== null) state.history.push({ role: "user", content: note });
};

describe("parseBranchHeader", () => {
    test.each<[string, string | null]>([
        ["## main", "main"],
        ["## main...origin/main", "main"],
        ["## feat/ui...origin/feat/ui [ahead 2, behind 1]", "feat/ui"],
        ["## main [gone]", "main"],
        ["## No commits yet on trunk", "trunk"],
        ["## Initial commit on master", "master"],
        ["## No commits yet on main...origin/main", "main"],
        ["## HEAD (no branch)", null],
    ])("%p", (header, branch) => {
        expect(parseBranchHeader(header)).toBe(branch);
    });
});

describe("injectGitStatus", () => {
    let repo: string;
    const config = {} as Config;
    const newState = (): SessionState =>
        ({ projectRoot: repo, history: [] }) as unknown as SessionState;
    const notes = (state: SessionState): string[] => state.history.map((m) => String(m.content));

    beforeEach(async () => {
        repo = await mkdtemp(join(tmpdir(), "ye-git-"));
        await $`git -C ${repo} init -q`.quiet();
    });

    afterEach(async () => {
        await rm(repo, { recursive: true, force: true });
    });

    test("shows the status on a chain's first turn only, and only when it changed", async () => {
        const state = newState();
        await injectGitStatus(state, config, true);
        expect(notes(state)).toEqual([expect.stringContaining("working tree clean")]);

        await injectGitStatus(state, config, true);
        expect(state.history).toHaveLength(1);

        await writeFile(join(repo, "a.txt"), "a");
        await injectGitStatus(state, config, false);
        expect(state.history).toHaveLength(1);
        expect(state.gitInfo?.dirty).toBe(true);

        await injectGitStatus(state, config, true);
        expect(notes(state)[1]).toContain("?? a.txt");

        await injectGitStatus(state, config, true);
        expect(state.history).toHaveLength(2);
    });

    test("a reset hash shows the same status again", async () => {
        const state = newState();
        await injectGitStatus(state, config, true);
        state.lastGitStatusHash = undefined;
        await injectGitStatus(state, config, true);
        expect(state.history).toHaveLength(2);
    });
});
