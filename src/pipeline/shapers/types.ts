import type { Config } from "../../config/index.ts";
import type { Provider } from "../../providers/index.ts";
import type { SessionHandle } from "../../storage/index.ts";
import type { SessionState } from "../state.ts";

// Mutable reply-token budget that shapers can read and lower. Wrapped in an
// object so reductions are visible to the orchestrator and to subsequent
// shapers in the chain.
export interface RequestBudget {
    maxTokens: number;
    // The budget the orchestrator started with this turn. clampBudget() never
    // raises above this — it's the ceiling for any post-shaping re-clamp.
    initialMaxTokens: number;
    // Running tally of tokens freed by history-mutating shapers this turn.
    // Used for shaper.applied event payloads + observability. Not consulted by
    // any trigger predicate — predicates stay self-contained on requestTokens.
    tokensFreedThisTurn: number;
}

export type SessionLog = Pick<SessionHandle, "appendEvent">;

export interface ShaperContext {
    readonly state: SessionState;
    // Where a compaction is recorded, so a resume does not undo it.
    readonly session: SessionLog;
    readonly provider: Provider;
    readonly config: Config;
    readonly model: string;
    readonly budget: RequestBudget;
}

// "skip"     — trigger condition not met, or the shaper can't help; try next.
// "applied"  — shaper mutated state.history; orchestrator re-assembles before
//              the next shaper runs. Chain continues.
// "done"     — request now fits; orchestrator stops the chain.
export type ShaperResult = "skip" | "applied" | "done";

export interface Shaper {
    readonly name: string;
    run(ctx: ShaperContext): Promise<ShaperResult>;
}
