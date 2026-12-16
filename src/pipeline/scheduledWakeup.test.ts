import { afterEach, describe, expect, test } from "bun:test";
import { anyBackgroundRunning, waitForAnyBackgroundCompletion } from "./backgroundWakeup.ts";
import {
    cancelScheduledWakeup,
    clampWakeupDelay,
    drainDueWakeup,
    getScheduledWakeup,
    scheduledWakeupNotice,
    scheduledWakeupSummary,
    scheduleWakeup,
    wakeupDue,
} from "./scheduledWakeup.ts";

const SESSION = "scheduled-wakeup-test";

afterEach(() => {
    cancelScheduledWakeup(SESSION);
});

describe("scheduledWakeup", () => {
    test("W1 clamps to 60..3600, and to 300 headless", () => {
        expect(clampWakeupDelay(5, false)).toBe(60);
        expect(clampWakeupDelay(90.4, false)).toBe(90);
        expect(clampWakeupDelay(99_999, false)).toBe(3600);
        expect(clampWakeupDelay(3600, true)).toBe(300);
    });

    test("W2 one pending per session: a second schedule replaces the first", () => {
        scheduleWakeup(SESSION, { reason: "first", delaySeconds: 60 }, 0);
        scheduleWakeup(SESSION, { reason: "second", delaySeconds: 120 }, 0);
        expect(getScheduledWakeup(SESSION)).toMatchObject({ reason: "second", dueAt: 120_000 });
    });

    test("W3 drains only once due", () => {
        scheduleWakeup(SESSION, { reason: "check CI", delaySeconds: 60 }, 0);
        expect(wakeupDue(SESSION, 59_999)).toBe(false);
        expect(drainDueWakeup(SESSION, 59_999)).toBeUndefined();
        expect(getScheduledWakeup(SESSION)).toBeDefined();
        expect(drainDueWakeup(SESSION, 60_000)?.reason).toBe("check CI");
        expect(getScheduledWakeup(SESSION)).toBeUndefined();
    });

    test("W4 the notice carries the reason and the prompt", () => {
        const w = scheduleWakeup(
            SESSION,
            { reason: "deploy settles", prompt: "check the health endpoint", delaySeconds: 60 },
            0,
        );
        const notice = scheduledWakeupNotice(w);
        expect(notice).toContain("deploy settles");
        expect(notice).toContain("check the health endpoint");
    });

    test("W5 summary for /status and /monitors", () => {
        expect(scheduledWakeupSummary(SESSION)).toBe("none");
        scheduleWakeup(SESSION, { reason: "poll", delaySeconds: 90 }, 0);
        expect(scheduledWakeupSummary(SESSION, 0)).toBe("in 1m 30s — poll");
    });

    test("W6 a pending wakeup keeps the background race alive and wins it when due", async () => {
        expect(anyBackgroundRunning(SESSION)).toBe(false);
        scheduleWakeup(SESSION, { reason: "now", delaySeconds: 60 }, Date.now() - 61_000);
        expect(anyBackgroundRunning(SESSION)).toBe(true);
        const kind = await waitForAnyBackgroundCompletion(SESSION, new AbortController().signal);
        expect(kind).toBe("wakeup");
    });
});
