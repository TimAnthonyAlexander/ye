import type { PermissionMode } from "../config/index.ts";
import type { ContextSnapshot } from "../context/snapshot.ts";
import type { ToolCallEntry } from "./toolCall.tsx";

export type ChatItem =
    | {
          readonly kind: "message";
          readonly id: string;
          readonly role: "user" | "assistant";
          readonly content: string;
          // The mode a user message was sent in; its bar takes that mode's colour.
          readonly mode?: PermissionMode;
          // The dim line under the reply that ended a chain: model, time, speed.
          readonly footer?: string;
      }
    | { readonly kind: "system"; readonly id: string; readonly content: string }
    | { readonly kind: "toolCall"; readonly entry: ToolCallEntry }
    | {
          readonly kind: "thinking";
          readonly id: string;
          readonly content: string;
          readonly status: "live" | "done";
          readonly startedAt: number;
          readonly elapsedMs?: number;
      }
    | { readonly kind: "context"; readonly id: string; readonly snapshot: ContextSnapshot };

// Sequence-based IDs for messages/system items. Module-level is fine because
// these are minted at creation time (in setItems handlers), never during a
// render — the previous bug was a counter that bumped every itemKey() call.
let idSeq = 0;
export const newChatItemId = (): string => `c${++idSeq}`;
