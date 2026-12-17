import type { PlanUsage, Seat, SeatProvider, SeatWindow } from "../dario/usage.ts";
import type { Role } from "../ui/theme.ts";
import { bar, type Line, lineWidth, type Segment } from "./statusLayout.ts";

const MAX_SEATS = 3;
const BAR_CELLS = 5;
// Below this the bars go first even when they would technically fit: the
// block sits under the status bar, and at that width it reads as noise.
const MIN_COLS_FOR_BARS = 70;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// `↺50m`, `↺3h`, `↺3d`.
export const formatResetIn = (ms: number): string => {
    const clamped = Math.max(0, ms);
    if (clamped < HOUR) return `${Math.max(1, Math.round(clamped / 60_000))}m`;
    const hours = Math.round(clamped / HOUR);
    if (hours < 24) return `${hours}h`;
    return `${Math.round(clamped / DAY)}d`;
};

const WEEKLY = "7d";

// Color carries the one thing worth interrupting for: a window that will run
// out before it resets. Everything else stays dim, including 99% of a week
// that ends in 50 minutes. dario's pace number is never printed — clamped to
// ±100 it is unreadable as a figure — it only decides the weekly warning.
// Negative pace means the seat is burning the week faster than time passes.
export const windowRole = (w: SeatWindow, pace7d: number | null, now: number): Role | null => {
    const remaining = w.resetAt === null ? Number.POSITIVE_INFINITY : w.resetAt - now;
    const weekly = w.name === WEEKLY;
    if (w.usedPercent >= 90 && remaining > (weekly ? 6 * HOUR : HOUR)) return "danger";
    if (weekly && pace7d !== null && pace7d < -30 && remaining > DAY) return "warning";
    return null;
};

type Detail = "bars" | "plain" | "last";

const cellText = (w: SeatWindow, detail: Detail, now: number): string => {
    const pct = `${Math.round(w.usedPercent)}%`.padStart(4);
    const reset = w.resetAt === null ? "" : ` ↺${formatResetIn(w.resetAt - now)}`;
    return detail === "bars"
        ? `${w.name} ${bar(w.usedPercent, BAR_CELLS)}${pct}${reset}`
        : `${w.name}${pct}${reset}`;
};

const hasReading = (seat: Seat): boolean => seat.readingAgeMs !== null && seat.windows.length > 0;

// The seat in use first, the rest in dario's order.
export const orderSeats = (usage: PlanUsage, provider: SeatProvider): readonly Seat[] => {
    const seats = usage.seats.filter((s) => s.provider === provider);
    const lead = usage.lead[provider] ?? null;
    const leadSeat = seats.find((s) => s.alias === lead);
    return leadSeat === undefined ? seats : [leadSeat, ...seats.filter((s) => s !== leadSeat)];
};

const columnsOf = (seats: readonly Seat[]): readonly string[] => {
    const names: string[] = [];
    for (const seat of seats) {
        if (!hasReading(seat)) continue;
        for (const w of seat.windows) if (!names.includes(w.name)) names.push(w.name);
    }
    return names;
};

const render = (
    seats: readonly Seat[],
    leadAlias: string | null,
    columns: readonly string[],
    detail: Detail,
    now: number,
    grayscale: boolean,
): readonly Line[] => {
    const aliasWidth = Math.max(...seats.map((s) => Bun.stringWidth(s.alias)));
    const sep = detail === "bars" ? "  ·  " : " · ";
    const widths = columns.map((name) =>
        Math.max(
            0,
            ...seats.map((s) => {
                const w = s.windows.find((x) => x.name === name);
                return w === undefined ? 0 : Bun.stringWidth(cellText(w, detail, now));
            }),
        ),
    );
    return seats.map((seat) => {
        const alias = seat.alias + " ".repeat(aliasWidth - Bun.stringWidth(seat.alias));
        const head: Segment = { text: `${alias}  `, dim: seat.alias !== leadAlias };
        if (!hasReading(seat)) return [head, { text: "…", dim: true }];
        const segs: Segment[] = [head];
        columns.forEach((name, i) => {
            const w = seat.windows.find((x) => x.name === name);
            const last = i === columns.length - 1;
            const width = widths[i] ?? 0;
            if (i > 0) {
                const prev = seat.windows.some((x) => x.name === columns[i - 1]);
                segs.push({
                    text: prev && w !== undefined ? sep : " ".repeat(sep.length),
                    dim: true,
                });
            }
            if (w === undefined) {
                if (!last) segs.push({ text: " ".repeat(width) });
                return;
            }
            const text = cellText(w, detail, now);
            const role = grayscale ? null : windowRole(w, seat.pace7d, now);
            segs.push(role === null ? { text, dim: true } : { text, role });
            if (!last) segs.push({ text: " ".repeat(width - Bun.stringWidth(text)) });
        });
        while (segs.length > 1 && segs[segs.length - 1]?.text.trim() === "") segs.pop();
        return segs;
    });
};

// One aligned line per seat, under the status bar. Narrowing drops the bars
// first, then every window but the longest (the last dario lists, 7d on a
// Claude seat). More than three seats collapse into a `+N more` line.
export const planUsageBlock = (
    usage: PlanUsage | null,
    provider: SeatProvider,
    width: number,
    now: number,
    grayscale = false,
): readonly Line[] => {
    if (usage === null) return [];
    const all = orderSeats(usage, provider);
    if (all.length === 0) return [];
    const seats = all.slice(0, MAX_SEATS);
    const leadAlias = usage.lead[provider] ?? null;
    const columns = columnsOf(seats);
    const attempts: readonly [Detail, readonly string[]][] = [
        ...(width >= MIN_COLS_FOR_BARS ? [["bars", columns] as [Detail, readonly string[]]] : []),
        ["plain", columns],
        ["last", columns.slice(-1)],
    ];
    let lines: readonly Line[] = [];
    for (const [detail, cols] of attempts) {
        lines = render(seats, leadAlias, cols, detail, now, grayscale);
        if (lines.every((l) => lineWidth(l) <= width)) break;
    }
    const extra = all.length - seats.length;
    return extra > 0 ? [...lines, [{ text: `+${extra} more · /status`, dim: true }]] : lines;
};
