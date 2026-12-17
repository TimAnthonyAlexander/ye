import { describe, expect, test } from "bun:test";
import {
    COMPLETED_LINGER_MS,
    FAILED_LINGER_MS,
    moveSelection,
    nextAgentExpiry,
    shownAgents,
} from "./subagentTabBar.tsx";

type Status = "running" | "completed" | "failed" | "killed";
const agent = (id: string, status: Status, endedAt: number | null = null) => ({
    id,
    status,
    endedAt,
});

describe("shownAgents", () => {
    const all = [
        ...Array.from({ length: 6 }, (_, i) => agent(`r${i}`, "running")),
        agent("done", "completed", 1_000),
        agent("failed", "failed", 1_000),
        agent("stopped", "killed", 1_000),
    ];
    const ids = (now: number, open = "main") => shownAgents(all, now, open).map((t) => t.id);

    test("every running agent is listed, however many", () => {
        expect(ids(1_000).filter((id) => id.startsWith("r"))).toHaveLength(6);
    });

    test("a clean finish leaves after 10s, a failure or a stop after 60s", () => {
        expect(ids(1_000 + COMPLETED_LINGER_MS - 1)).toContain("done");
        expect(ids(1_000 + COMPLETED_LINGER_MS)).not.toContain("done");
        expect(ids(1_000 + COMPLETED_LINGER_MS)).toEqual(
            expect.arrayContaining(["failed", "stopped"]),
        );
        expect(ids(1_000 + FAILED_LINGER_MS)).not.toContain("failed");
        expect(ids(1_000 + FAILED_LINGER_MS)).not.toContain("stopped");
    });

    test("the agent on screen stays whatever its age", () => {
        expect(ids(1_000_000, "done")).toContain("done");
    });

    test("the next expiry is the soonest one still ahead", () => {
        expect(nextAgentExpiry(all, 1_000)).toBe(1_000 + COMPLETED_LINGER_MS);
        expect(nextAgentExpiry(all, 1_000 + COMPLETED_LINGER_MS)).toBe(1_000 + FAILED_LINGER_MS);
        expect(nextAgentExpiry(all, 1_000 + FAILED_LINGER_MS)).toBeNull();
    });
});

const TABS = ["main", "a1", "a2"];

describe("moveSelection", () => {
    test("down walks the list one agent at a time", () => {
        expect(moveSelection(TABS, "main", "down")).toBe("a1");
        expect(moveSelection(TABS, "a1", "down")).toBe("a2");
    });

    test("up walks back the same way", () => {
        expect(moveSelection(TABS, "a2", "up")).toBe("a1");
        expect(moveSelection(TABS, "a1", "up")).toBe("main");
    });

    // The one asymmetry, and it is deliberate: ↑ is the way out, ↓ is not.
    test("up off the top row hands the keys back", () => {
        expect(moveSelection(TABS, "main", "up")).toBeNull();
    });

    test("down off the bottom row stays put instead of wrapping to main", () => {
        expect(moveSelection(TABS, "a2", "down")).toBe("a2");
    });

    test("with no agents running, main is the only row and up still exits", () => {
        expect(moveSelection(["main"], "main", "down")).toBe("main");
        expect(moveSelection(["main"], "main", "up")).toBeNull();
    });

    test("a selection that no longer exists is treated as the top row", () => {
        expect(moveSelection(TABS, "gone", "down")).toBe("a1");
        expect(moveSelection(TABS, "gone", "up")).toBeNull();
    });
});
