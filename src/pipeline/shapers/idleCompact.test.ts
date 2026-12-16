import { describe, expect, test } from "bun:test";
import type { Config } from "../../config/index.ts";
import type { Message } from "../../providers/index.ts";
import { newShapingFlags, newTurnState, type SessionState } from "../state.ts";
import {
    DEFAULT_IDLE_COMPACT_MIN_TOKENS,
    idleCompactDelayMs,
    idleCompactFloor,
    shouldIdleCompact,
} from "./idleCompact.ts";

const config = (compact?: Config["compact"]): Config => ({
    defaultProvider: "stub",
    providers: {},
    defaultModel: { provider: "stub", model: "m" },
    ...(compact ? { compact } : {}),
});

const stateWith = (chars: number, contextWindow: number): SessionState => ({
    sessionId: "s",
    projectId: "p",
    projectRoot: "/tmp",
    mode: "NORMAL",
    contextWindow,
    history: [{ role: "user", content: "x".repeat(chars) } as Message],
    sessionRules: [],
    denialTrail: null,
    compactedThisTurn: false,
    shapingFlags: newShapingFlags(),
    globalTurnIndex: 0,
    selectedMemory: null,
    headless: false,
    turnState: newTurnState(),
    ghostWaitFiredThisPrompt: false,
    ghostWaitSuppressNext: false,
});

describe("idle compaction", () => {
    test("I1 defaults to 54 minutes off Claude; 0 disables", () => {
        expect(idleCompactDelayMs(config(), "openai", "gpt-6.2-sol")).toBe(54 * 60_000);
        expect(
            idleCompactDelayMs(config({ threshold: 0.5, idleMinutes: 0 }), "openai", "m"),
        ).toBeNull();
    });

    test("I1b on Claude it defaults to the cache lifetime; config still wins", () => {
        expect(idleCompactDelayMs(config(), "anthropic", "claude-opus-5-5")).toBe(5 * 60_000);
        expect(idleCompactDelayMs(config(), "dario", "claude-opus-5-5")).toBe(60 * 60_000);
        expect(idleCompactDelayMs(config({ threshold: 0.8, idleMinutes: 20 }), "dario", "m")).toBe(
            20 * 60_000,
        );
    });

    test("I2 the floor is 200K or the compaction trigger, whichever is lower", () => {
        expect(idleCompactFloor(config(), 1_000_000)).toBe(DEFAULT_IDLE_COMPACT_MIN_TOKENS);
        expect(idleCompactFloor(config(), 100_000)).toBe(80_000);
        expect(idleCompactFloor(config({ threshold: 0.8, idleMinTokens: 50_000 }), 128_000)).toBe(
            50_000,
        );
    });

    test("I3 runs only at or above the floor", () => {
        // estimateTokens is chars/4: 320K chars ~ 80K tokens, the floor for a 100K window.
        expect(shouldIdleCompact(stateWith(320_000, 100_000), config(), "stub", "m")).toBe(true);
        expect(shouldIdleCompact(stateWith(300_000, 100_000), config(), "stub", "m")).toBe(false);
        expect(
            shouldIdleCompact(
                stateWith(400_000, 200_000),
                config({ threshold: 0.5, idleMinutes: 0 }),
                "stub",
                "m",
            ),
        ).toBe(false);
    });
});
