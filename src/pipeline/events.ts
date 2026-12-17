import type { PermissionPromptPayload, PromptResponse } from "../permissions/index.ts";
import type { ProviderError, ProviderUsage, ReasoningDetail } from "../providers/index.ts";
import type { ToolResult, UserQuestionOption } from "../tools/index.ts";
import type { GoalUpdateStatus } from "./goal.ts";

export interface UserQuestionPayload {
    readonly question: string;
    readonly options: readonly UserQuestionOption[];
    readonly multiSelect: boolean;
}

// Why a tool call that never ran was refused. A failed result with no kind is
// the tool itself failing. The UI draws the three differently, and the error
// text cannot tell them apart reliably: a hook writes whatever it likes.
export type ToolRefusal = "denied" | "blocked";

export type StopReason =
    | "end_turn"
    | "max_turns"
    | "context_overflow"
    | "plan_loop_guard"
    | "budget_exhausted"
    | "user_cancel"
    | "error"
    | "continue"; // non-terminal turn boundary; queryLoop runs another turn

export type Event =
    | { readonly type: "turn.start"; readonly turnIndex: number }
    | { readonly type: "model.text"; readonly delta: string }
    | { readonly type: "model.reasoning"; readonly delta: string }
    | {
          readonly type: "model.reasoningDetails";
          readonly details: readonly ReasoningDetail[];
      }
    | {
          readonly type: "model.toolCall.starting";
          readonly id: string;
          readonly name: string;
      }
    | {
          readonly type: "model.toolCall";
          readonly id: string;
          readonly name: string;
          readonly args: unknown;
      }
    | {
          readonly type: "model.usage";
          readonly provider: string;
          readonly model: string;
          readonly usage: ProviderUsage;
      }
    | {
          readonly type: "permission.prompt";
          readonly payload: PermissionPromptPayload;
          respond(decision: PromptResponse): void;
      }
    | {
          readonly type: "tool.start";
          readonly id: string;
          readonly name: string;
          readonly args: unknown;
      }
    | {
          readonly type: "tool.end";
          readonly id: string;
          readonly name: string;
          readonly result: ToolResult;
          readonly refusal?: ToolRefusal;
      }
    | {
          readonly type: "tool.progress";
          readonly id: string;
          readonly lines: readonly string[];
      }
    | { readonly type: "mode.changed"; readonly mode: string }
    | {
          readonly type: "shaper.applied";
          readonly name: string;
          readonly tokensFreed: number;
      }
    | {
          readonly type: "recovery.retry";
          readonly attempt: number;
          readonly kind: string;
          readonly action:
              | "lowered_max_tokens"
              | "non_streaming"
              | "force_shaper"
              | "fallback_model"
              | "backoff"
              | "continued"
              | "dropped_thinking";
          readonly waitMs?: number;
          // Set only for action "fallback_model": the model the call moved to.
          // Switching model silently is the one recovery step a user must see.
          readonly provider?: string;
          readonly model?: string;
      }
    | {
          // A /goal check at the end of a chain, or the chain stopping without
          // one (stalled).
          readonly type: "goal.update";
          readonly status: GoalUpdateStatus;
          readonly condition: string;
          readonly reason: string;
      }
    | {
          readonly type: "userQuestion.prompt";
          readonly id: string;
          readonly payload: UserQuestionPayload;
          respond(answer: string): void;
      }
    | {
          readonly type: "turn.end";
          readonly stopReason: StopReason;
          readonly error?: ProviderError;
          // Human-readable detail for stops that are neither errors nor plain
          // end-of-turn (currently budget_exhausted).
          readonly message?: string;
      };

// A subset of Event that's safe to persist to the JSONL transcript (no callbacks).
export interface TranscriptEvent {
    readonly type: string;
    readonly [key: string]: unknown;
}

export const transcriptable = (event: Event): TranscriptEvent => {
    if (event.type === "permission.prompt") {
        return { type: event.type, payload: event.payload };
    }
    if (event.type === "userQuestion.prompt") {
        return { type: event.type, id: event.id, payload: event.payload };
    }
    return event as unknown as TranscriptEvent;
};
