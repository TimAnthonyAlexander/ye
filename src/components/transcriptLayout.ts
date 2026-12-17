import type { ChatItem } from "./chat.tsx";
import { joinsRun } from "./runSummary.ts";
import type { ToolCallEntry } from "./toolCall.tsx";

// Under a second there is nothing worth a line: `Thought for 0s` said only
// that the model had reasoning switched on.
export const MIN_THINKING_MS = 1000;

export type RenderUnit =
    | {
          readonly kind: "single";
          readonly key: string;
          readonly item: ChatItem;
          // Folded thinking time shown on a tool call's line.
          readonly thoughtMs?: number;
      }
    | {
          // Two or more consecutive routine calls, drawn as one line. A run of
          // one is a "single": a summary of one call hides its argument for
          // nothing.
          readonly kind: "run";
          readonly key: string;
          readonly entries: readonly ToolCallEntry[];
          // Folded thinking summed over the whole run.
          readonly thoughtMs: number;
      };

export const itemKey = (item: ChatItem): string =>
    item.kind === "toolCall" ? `t-${item.entry.id}` : `c-${item.id}`;

const thinkingMs = (item: ChatItem): number =>
    item.kind === "thinking" && item.status === "done" ? (item.elapsedMs ?? 0) : 0;

// Whether a finished think is drawn on a line of its own. Verbose draws every
// one; otherwise a sub-second think is dropped, and one followed by a tool call,
// however long, is folded into that call, so the calls on either side of it
// stay one run.
const foldsInto = (item: ChatItem, next: ChatItem | undefined, verbose: boolean): boolean =>
    !verbose &&
    item.kind === "thinking" &&
    item.status === "done" &&
    (thinkingMs(item) < MIN_THINKING_MS || next?.kind === "toolCall");

// A finished think with no call after it folds back into the tool line before
// it, so the transcript still reads in order.
const foldsBack = (item: ChatItem, verbose: boolean): boolean =>
    !verbose && item.kind === "thinking" && item.status === "done";

type ToolCallItem = Extract<ChatItem, { kind: "toolCall" }>;

const runUnit = (items: readonly ToolCallItem[], thoughtMs: number): RenderUnit =>
    items.length === 1
        ? {
              kind: "single",
              key: itemKey(items[0]!),
              item: items[0]!,
              ...(thoughtMs > 0 ? { thoughtMs } : {}),
          }
        : {
              kind: "run",
              key: `r-${items[0]!.entry.id}`,
              entries: items.map((item) => item.entry),
              thoughtMs,
          };

// Consecutive calls collapse into one run; model text, a notice,
// or a failure that is still the newest item ends it. Verbose draws every call
// on its own line.
export const groupItems = (items: readonly ChatItem[], verbose: boolean): readonly RenderUnit[] => {
    const units: RenderUnit[] = [];
    let run: ToolCallItem[] = [];
    let runThought = 0;
    let carried = 0;
    const endRun = (): void => {
        if (run.length > 0) units.push(runUnit(run, runThought));
        run = [];
        runThought = 0;
    };
    for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx]!;
        if (foldsInto(item, items[idx + 1], verbose)) {
            carried += items[idx + 1]?.kind === "toolCall" ? thinkingMs(item) : 0;
            continue;
        }
        if (foldsBack(item, verbose)) {
            if (run.length > 0) {
                runThought += thinkingMs(item);
                continue;
            }
            const last = units[units.length - 1];
            if (last?.kind === "single" && last.item.kind === "toolCall") {
                units[units.length - 1] = {
                    ...last,
                    thoughtMs: (last.thoughtMs ?? 0) + thinkingMs(item),
                };
                continue;
            }
        }
        const thought = carried;
        carried = 0;

        if (
            !verbose &&
            item.kind === "toolCall" &&
            joinsRun(item.entry, idx === items.length - 1)
        ) {
            run.push(item);
            runThought += thought;
            continue;
        }
        endRun();
        units.push({
            kind: "single",
            key: itemKey(item),
            item,
            ...(thought > 0 ? { thoughtMs: thought } : {}),
        });
    }
    endRun();
    return units;
};

// Prose and notices draw their own blank line below; tool lines and thinking
// lines draw none, so a run of tool calls stays a tight block.
export const endsWithBlank = (unit: RenderUnit): boolean =>
    unit.kind === "single" && unit.item.kind !== "toolCall" && unit.item.kind !== "thinking";

const isProse = (unit: RenderUnit): boolean => endsWithBlank(unit);

// Blank lines go around the model's text and before a thinking line: one
// before prose or thinking that follows a tool line (prose already leaves one
// after itself), none between tool lines.
export const blankBefore = (
    prev: RenderUnit | undefined,
    unit: RenderUnit,
    verbose: boolean,
): boolean =>
    prev !== undefined &&
    !endsWithBlank(prev) &&
    (isProse(unit) || (verbose && drawsDiff(prev)) || (isThinking(unit) && !isThinking(prev)));

// A thinking line opens the model's next step, so it sits apart from the calls
// above it. A short think that later folds into the following tool line stops
// being a unit of its own and takes its gap with it.
const isThinking = (unit: RenderUnit): boolean =>
    unit.kind === "single" && unit.item.kind === "thinking";

// In verbose an Edit draws a multi-row diff under its line; whatever follows it, even
// another tool or thinking line, needs a gap or it reads as part of the diff.
const drawsDiff = (unit: RenderUnit): boolean =>
    unit.kind === "single" &&
    unit.item.kind === "toolCall" &&
    unit.item.entry.name === "Edit" &&
    unit.item.entry.status !== "error";
