import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSession, replaySessionFile, type SessionHandle } from "../storage/index.ts";
import { getProjectDir } from "../storage/paths.ts";
import { hashContent, recordFile } from "../tools/fs.ts";
import { changedFilesNote } from "./changedFiles.ts";
import { restoreSeenFiles, saveSeenFiles } from "./seenFiles.ts";
import { newTurnState, type SessionState } from "./state.ts";

let dir: string;
let session: SessionHandle;
let projectId: string;

const newState = (): SessionState =>
    ({ turnState: newTurnState(), projectRoot: dir }) as unknown as SessionState;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ye-seen-"));
    projectId = `seen-test-${crypto.randomUUID()}`;
    session = await openSession(projectId);
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(getProjectDir(projectId), { recursive: true, force: true });
});

const linesOf = async (): Promise<Record<string, unknown>[]> =>
    (await Bun.file(session.path).text())
        .split("\n")
        .filter((l) => l.length > 0)
        .map((l) => JSON.parse(l) as Record<string, unknown>);

describe("saveSeenFiles", () => {
    test("writes only what changed since the last save", async () => {
        const state = newState();
        const a = join(dir, "a.ts");
        await writeFile(a, "a\n");
        await recordFile(state.turnState, a, "a\n");
        await saveSeenFiles(state, session);
        await saveSeenFiles(state, session);
        state.turnState.readFiles.delete(a);
        await saveSeenFiles(state, session);

        const events = await linesOf();
        expect(events).toHaveLength(2);
        expect(events[0]?.files).toEqual([
            expect.objectContaining({ path: a, hash: hashContent("a\n") }),
        ]);
        expect(events[1]).toMatchObject({ files: [], removed: [a] });
    });
});

describe("restoreSeenFiles", () => {
    test("a resumed session can edit unchanged files and is told about changed ones", async () => {
        const before = newState();
        const same = join(dir, "same.ts");
        const changed = join(dir, "changed.ts");
        const gone = join(dir, "gone.ts");
        for (const [path, text] of [
            [same, "same\n"],
            [changed, "old\n"],
            [gone, "gone\n"],
        ] as const) {
            await writeFile(path, text);
            await recordFile(before.turnState, path, text);
        }
        await saveSeenFiles(before, session);

        await writeFile(changed, "new content\n");
        await unlink(gone);

        const replayed = await replaySessionFile(session.path);
        const after = newState();
        await restoreSeenFiles(after, replayed.seenFiles);

        expect(after.turnState.readFiles.get(same)?.content).toBe("same\n");
        const note = await changedFilesNote(after.turnState, dir);
        expect(note).toContain("changed.ts changed on disk since you last read it. Read it again");
        expect(note).toContain("gone.ts no longer exists.");
        expect(note).not.toContain("same.ts");
        expect(note).not.toContain("Diff lines");
        expect([...after.turnState.readFiles.keys()]).toEqual([same]);

        await saveSeenFiles(after, session);
        const again = await replaySessionFile(session.path);
        expect(again.seenFiles.map((f) => f.path)).toEqual([same]);
    });

    test("a rewind in the transcript forgets every file", async () => {
        const state = newState();
        const a = join(dir, "a.ts");
        await writeFile(a, "a\n");
        await session.appendEvent({ type: "user.message", content: "hi" });
        await session.appendEvent({ type: "prompt.start", firstTurnGlobalIdx: 1, preview: "hi" });
        await recordFile(state.turnState, a, "a\n");
        await saveSeenFiles(state, session);
        await session.appendEvent({ type: "rewind", upToPrompt: 0, firstTurnGlobalIdx: 1 });
        expect((await replaySessionFile(session.path)).seenFiles).toEqual([]);
    });
});
