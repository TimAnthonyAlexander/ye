import { describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG } from "../config/defaults.ts";
import { mainChainTurnCap } from "./index.ts";

describe("mainChainTurnCap", () => {
    test("the main chain has no turn limit by default", () => {
        expect(mainChainTurnCap(DEFAULT_CONFIG)).toBe(Infinity);
        expect(mainChainTurnCap({ ...DEFAULT_CONFIG, maxTurns: undefined })).toBe(Infinity);
    });

    test("a configured maxTurns.master still caps it", () => {
        expect(
            mainChainTurnCap({ ...DEFAULT_CONFIG, maxTurns: { master: 40, subagent: 100 } }),
        ).toBe(40);
    });
});
