import type { PlanUsage, SeatProvider } from "../dario/usage.ts";
import { planUsageBlock } from "./planUsageLayout.ts";
import {
    costLine,
    type FooterInput,
    type Line,
    lineWidth,
    placeLine,
    updateLine,
} from "./statusLayout.ts";

export interface PlanReading {
    readonly provider: SeatProvider;
    readonly usage: PlanUsage | null;
}

export interface FooterRow {
    readonly left: Line;
    readonly right: Line;
}

const GAP = 3;

// Right-aligned, the accounts must still read as one table: every line as wide
// as the widest.
const block = (lines: readonly Line[]): readonly Line[] => {
    const width = Math.max(0, ...lines.map(lineWidth));
    return lines.map((l) => [...l, { text: " ".repeat(width - lineWidth(l)) }]);
};

// Under the composer: where you are, the cost and an update notice on the
// left; the plan's accounts as a table against the right edge. When the table
// does not fit beside the left column it takes the full width under it. With
// no accounts to show, the cost moves to the right of the first row.
export const footerRows = (
    s: FooterInput,
    plan: PlanReading | null,
    width: number,
    now: number,
    planOnly = false,
): readonly FooterRow[] => {
    const seats = (w: number): readonly Line[] =>
        plan === null ? [] : block(planUsageBlock(plan.usage, plan.provider, w, now, planOnly));
    const update = planOnly ? null : updateLine(s);
    if (seats(width).length === 0) {
        if (planOnly) return [];
        const rows: FooterRow[] = [{ left: placeLine(s), right: costLine(s) ?? [] }];
        if (update !== null) rows.push({ left: update, right: [] });
        return rows;
    }
    const left = planOnly
        ? []
        : [placeLine(s), costLine(s), update].filter((l): l is Line => l !== null);
    const budget = width - Math.max(0, ...left.map(lineWidth)) - (left.length > 0 ? GAP : 0);
    const beside = seats(budget);
    if (beside.every((l) => lineWidth(l) <= budget)) {
        return Array.from({ length: Math.max(left.length, beside.length) }, (_, i) => ({
            left: left[i] ?? [],
            right: beside[i] ?? [],
        }));
    }
    return [
        ...left.map((l) => ({ left: l, right: [] })),
        ...seats(width).map((r) => ({ left: [], right: r })),
    ];
};
