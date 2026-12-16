import { describe, expect, test } from "bun:test";
import { parseBranchHeader } from "./gitStatus.ts";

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
