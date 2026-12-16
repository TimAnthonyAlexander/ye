export interface ScheduledWakeup {
    readonly reason: string;
    readonly prompt?: string;
    readonly scheduledAt: number;
    readonly dueAt: number;
}

export const MIN_WAKEUP_DELAY_SEC = 60;
export const MAX_WAKEUP_DELAY_SEC = 3600;
// A `-p` run has no one to come back to it, and every wakeup holds the process
// open; the headless pump already caps the number of wakeups, this caps each.
export const HEADLESS_MAX_WAKEUP_DELAY_SEC = 300;

// One pending wakeup per session, not a queue: a self-paced loop reschedules
// itself each iteration, so a second call means "instead", never "as well".
const pending = new Map<string, ScheduledWakeup>();

export const clampWakeupDelay = (delaySeconds: number, headless: boolean): number => {
    const max = headless ? HEADLESS_MAX_WAKEUP_DELAY_SEC : MAX_WAKEUP_DELAY_SEC;
    return Math.min(max, Math.max(MIN_WAKEUP_DELAY_SEC, Math.round(delaySeconds)));
};

export const scheduleWakeup = (
    sessionId: string,
    input: { readonly reason: string; readonly prompt?: string; readonly delaySeconds: number },
    now: number = Date.now(),
): ScheduledWakeup => {
    const wakeup: ScheduledWakeup = {
        reason: input.reason,
        ...(input.prompt !== undefined && input.prompt.trim().length > 0
            ? { prompt: input.prompt.trim() }
            : {}),
        scheduledAt: now,
        dueAt: now + input.delaySeconds * 1000,
    };
    pending.set(sessionId, wakeup);
    return wakeup;
};

export const cancelScheduledWakeup = (sessionId: string): ScheduledWakeup | undefined => {
    const wakeup = pending.get(sessionId);
    pending.delete(sessionId);
    return wakeup;
};

export const getScheduledWakeup = (sessionId: string): ScheduledWakeup | undefined =>
    pending.get(sessionId);

export const hasPendingWakeup = (sessionId: string): boolean => pending.has(sessionId);

export const wakeupDue = (sessionId: string, now: number = Date.now()): boolean => {
    const wakeup = pending.get(sessionId);
    return wakeup !== undefined && now >= wakeup.dueAt;
};

// Removes the wakeup only once it is due, so a turn the user started before
// the timer fired does not swallow it.
export const drainDueWakeup = (
    sessionId: string,
    now: number = Date.now(),
): ScheduledWakeup | undefined => {
    if (!wakeupDue(sessionId, now)) return undefined;
    return cancelScheduledWakeup(sessionId);
};

export const scheduledWakeupNotice = (wakeup: ScheduledWakeup): string => {
    const lines = [`The wakeup you scheduled with ScheduleWakeup is due. Reason: ${wakeup.reason}`];
    if (wakeup.prompt !== undefined) lines.push(`What you asked to do now: ${wakeup.prompt}`);
    lines.push(
        "Do that iteration now. To keep looping, call ScheduleWakeup again at the end; to stop, simply do not reschedule.",
    );
    return lines.join("\n");
};

const formatIn = (ms: number): string => {
    const seconds = Math.max(0, Math.round(ms / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    return seconds % 60 === 0 ? `${minutes}m` : `${minutes}m ${seconds % 60}s`;
};

export const scheduledWakeupSummary = (sessionId: string, now: number = Date.now()): string => {
    const wakeup = pending.get(sessionId);
    if (wakeup === undefined) return "none";
    return `in ${formatIn(wakeup.dueAt - now)} — ${wakeup.reason}`;
};
