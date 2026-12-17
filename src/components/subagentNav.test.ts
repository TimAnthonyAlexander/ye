import { describe, expect, test } from "bun:test";
import { moveSelection } from "./subagentTabBar.tsx";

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
