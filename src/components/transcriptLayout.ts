import type { ChatItem } from "./chat.tsx";
import { joinsRun } from "./runSummary.ts";
import type { ToolCallEntry } from "./toolCall.tsx";

// A think shorter than this, followed by a tool call, is folded into that
// call's line as `· 5s thought` instead of taking a line of its own.
export const FOLD_THINKING_MS = 10_000;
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

// Boundary index: items[0..return) are stable enough to commit to <Static>
// (scrollback) right now; items[return..] must remain in the live region.
//
// Anything in the live region re-renders on every animation frame
// (Thinking spinner, RunningGlyph). When the live region's total height
// exceeds the terminal viewport, Ink falls back to clearTerminal-based
// redraws and the screen flickers. So we want the live region to be as
// small as possible during a turn.
//
// An item must stay dynamic if either:
//   (1) it's a tool call still running — its glyph/progress will change, or
//   (2) it's a routine call at the trailing edge — the run it belongs to has
//       not ended, and the next call could still join it. A committed run
//       summary can never change, so a run is committed only once something
//       that is not part of it has arrived, or the chain has ended, or
//   (3) it's a thinking block at the trailing edge — whether it folds into a
//       tool line depends on what arrives after it, and once committed to
//       <Static> it could never fold.
//
// As soon as we walk back past one item that cannot join a run, everything
// earlier is safe: runs are consecutive-only, so nothing can merge backward
// across it.
//
// Verbose forms no runs and folds no thinks, so (2) and (3) do not apply: a
// finished call is committed at once. Holding it would keep up to 100 result
// lines per call in the live region for the whole chain, taller than the
// terminal within a few calls.
export const computeDynamicStart = (items: readonly ChatItem[], verbose: boolean): number => {
    let i = items.length;
    while (i > 0) {
        const item = items[i - 1]!;
        const mustStayDynamic =
            (item.kind === "toolCall" &&
                (item.entry.status === "running" || (!verbose && joinsRun(item.entry)))) ||
            (item.kind === "thinking" && (!verbose || item.status !== "done"));
        if (!mustStayDynamic) break;
        i--;
    }
    return i;
};

const thinkingMs = (item: ChatItem): number =>
    item.kind === "thinking" && item.status === "done" ? (item.elapsedMs ?? 0) : 0;

// Whether a finished think is drawn on a line of its own. Verbose draws every
// one; otherwise a sub-second think is dropped, and a short one followed by a
// tool call is folded into that call.
const foldsInto = (item: ChatItem, next: ChatItem | undefined, verbose: boolean): boolean =>
    !verbose &&
    item.kind === "thinking" &&
    item.status === "done" &&
    (thinkingMs(item) < MIN_THINKING_MS ||
        (thinkingMs(item) < FOLD_THINKING_MS && next?.kind === "toolCall"));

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

// Consecutive routine calls collapse into one run; model text, a long think,
// a notice, or any call that cannot join (Edit, Write, Task, a failure, a
// prompted call) ends it. Verbose draws every call on its own line.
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
        const thought = carried;
        carried = 0;

        if (!verbose && item.kind === "toolCall" && joinsRun(item.entry)) {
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
// after itself), none between tool lines. Decided by the unit being drawn and the one before it,
// never the one after, because a unit committed to <Static> cannot be redrawn
// when its successor arrives.
export const blankBefore = (prev: RenderUnit | undefined, unit: RenderUnit): boolean =>
    prev !== undefined &&
    !endsWithBlank(prev) &&
    (isProse(unit) || drawsDiff(prev) || (isThinking(unit) && !isThinking(prev)));

// A thinking line opens the model's next step, so it sits apart from the calls
// above it. A short think that later folds into the following tool line stops
// being a unit of its own and takes its gap with it.
const isThinking = (unit: RenderUnit): boolean =>
    unit.kind === "single" && unit.item.kind === "thinking";

// An Edit draws a multi-row diff under its line; whatever follows it, even
// another tool or thinking line, needs a gap or it reads as part of the diff.
const drawsDiff = (unit: RenderUnit): boolean =>
    unit.kind === "single" &&
    unit.item.kind === "toolCall" &&
    unit.item.entry.name === "Edit" &&
    unit.item.entry.status !== "error";

export interface CommittedUnits {
    readonly count: number;
    readonly verbose: boolean;
    readonly units: readonly RenderUnit[];
}

export const NO_COMMITTED_UNITS: CommittedUnits = { count: 0, verbose: false, units: [] };

// <Static> prints each unit once, by position, and never redraws one. Grouping
// the whole committed prefix afresh each time let a newly committed item merge
// into a unit already printed — a Read joining the run of the Read before it,
// or a folded think joining the two — which left the unit count unchanged, so
// Static printed nothing and the call never reached scrollback. Grouping only
// the newly committed items and appending makes that impossible. A shrinking
// boundary or a verbosity flip comes with a remount, which starts over.
export const extendCommitted = (
    prev: CommittedUnits,
    items: readonly ChatItem[],
    count: number,
    verbose: boolean,
): CommittedUnits => {
    if (count === prev.count && verbose === prev.verbose) return prev;
    if (count < prev.count || verbose !== prev.verbose) {
        return { count, verbose, units: groupItems(items.slice(0, count), verbose) };
    }
    return {
        count,
        verbose,
        units: [...prev.units, ...groupItems(items.slice(prev.count, count), verbose)],
    };
};
