import { describe, expect, test } from "bun:test";
import { nextMode, planExitMode } from "./modes.ts";

describe("nextMode", () => {
    test("Shift+Tab switches AUTO and PLAN by default", () => {
        expect(nextMode("AUTO", "AUTO")).toBe("PLAN");
        expect(nextMode("PLAN", "AUTO")).toBe("AUTO");
        expect(nextMode("PLAN", "PLAN")).toBe("AUTO");
    });

    test("NORMAL joins the cycle only when sessions start in it", () => {
        expect(nextMode("NORMAL", "NORMAL")).toBe("AUTO");
        expect(nextMode("AUTO", "NORMAL")).toBe("PLAN");
        expect(nextMode("PLAN", "NORMAL")).toBe("NORMAL");
    });

    test("a NORMAL reached by /mode leaves into the two-mode cycle", () => {
        expect(nextMode("NORMAL", "AUTO")).toBe("AUTO");
    });
});

test("an accepted plan switches into AUTO unless NORMAL is the default", () => {
    expect(planExitMode(undefined)).toBe("AUTO");
    expect(planExitMode("AUTO")).toBe("AUTO");
    expect(planExitMode("PLAN")).toBe("AUTO");
    expect(planExitMode("NORMAL")).toBe("NORMAL");
});
