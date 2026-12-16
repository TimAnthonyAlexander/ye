import {
    createContext,
    createElement,
    type ReactNode,
    useContext,
    useEffect,
    useState,
} from "react";

// Measured (2026-12-16, thinking row + status bar, truecolor): 7.5% CPU at
// 12 fps, 10.9% at 20, 14.0% at 30, against 10.7% for the old per-component
// timers. 30 fps still fit the frame budget, but 20 is the shimmer's rate in
// the research and costs what the old spinner did; the terminal's own paint
// and tmux were not in the measurement.
export const CLOCK_FPS = 20;
export const CLOCK_INTERVAL_MS = Math.round(1000 / CLOCK_FPS);

type Listener = (now: number) => void;

const listeners = new Set<Listener>();
let consumers = 0;
let timer: ReturnType<typeof setInterval> | null = null;

const emit = (): void => {
    const now = Date.now();
    for (const listener of listeners) listener(now);
};

const sync = (): void => {
    if (consumers > 0 && timer === null) timer = setInterval(emit, CLOCK_INTERVAL_MS);
    else if (consumers === 0 && timer !== null) {
        clearInterval(timer);
        timer = null;
    }
};

// The timer runs only while something animated is mounted: an idle prompt
// costs no wakeups at all.
export const retainClock = (): (() => void) => {
    consumers += 1;
    sync();
    let released = false;
    return () => {
        if (released) return;
        released = true;
        consumers -= 1;
        sync();
    };
};

export const onClockTick = (listener: Listener): (() => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

export const clockRunning = (): boolean => timer !== null;

// Fires one tick now, outside the timer. For tests and the render benchmark.
export const advanceClock = (): void => emit();

const ClockContext = createContext<number | null>(null);

// Ink 5 renders in React's legacy mode, where every setState outside an event
// handler commits on its own. One hook per animated component would mean one
// commit and one Yoga layout per component per tick; a single provider whose
// value is the time means one commit per tick, however many spinners run.
export const AnimationClockProvider = ({ children }: { readonly children: ReactNode }) => {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => onClockTick(setNow), []);
    return createElement(ClockContext.Provider, { value: now }, children);
};

// Wall-clock milliseconds, refreshed on every clock tick. Animations derive
// their frame from elapsed time rather than counting ticks, so a busy event
// loop drops frames instead of slowing the motion down.
export const useAnimationTime = (): number => {
    const shared = useContext(ClockContext);
    const hasProvider = shared !== null;
    const [local, setLocal] = useState(() => Date.now());
    useEffect(() => {
        const release = retainClock();
        const off = hasProvider ? null : onClockTick(setLocal);
        return () => {
            off?.();
            release();
        };
    }, [hasProvider]);
    return shared ?? local;
};

export const frameAt = (elapsedMs: number, frameMs: number, count: number): number =>
    Math.floor(Math.max(0, elapsedMs) / frameMs) % count;
