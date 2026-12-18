// A terminal sends no key-up event for Space, so a hold is read off the key's
// auto-repeat: after the OS's initial delay, spaces arrive every 30–100ms for
// as long as the key is down. A few spaces at that pace is a hold; the first
// gap they leave is the release.

// The OS waits this long before the first repeat (macOS lets it go to ~1s).
const FIRST_GAP_MS = 1000;
// Repeats arrive faster than anyone taps a key.
const REPEAT_GAP_MS = 150;
// The press plus three repeats: two quick taps after a pause never count.
export const HOLD_SPACES = 4;
const MIN_RELEASE_MS = 200;

export class HoldDetector {
    private count = 0;
    private last = 0;
    private interval = REPEAT_GAP_MS;

    // `count` spaces arrived at `now` (a busy event loop hands repeats over in
    // one chunk). Returns how many spaces of the run were typed into the draft
    // when this confirms a hold, else null.
    space(count: number, now: number): number | null {
        const gap = now - this.last;
        const continues =
            this.count > 0 && gap <= (this.count === 1 ? FIRST_GAP_MS : REPEAT_GAP_MS);
        if (!continues) {
            this.count = 0;
            this.interval = REPEAT_GAP_MS;
        } else if (this.count > 1) {
            this.interval = Math.min(this.interval, gap / count);
        }
        this.count += count;
        this.last = now;
        if (this.count < HOLD_SPACES) return null;
        const typed = this.count;
        this.count = 0;
        return typed;
    }

    other(): void {
        this.count = 0;
    }

    // How long without a space means the key was let go, from the pace the
    // repeats came at.
    releaseGapMs(): number {
        return Math.max(MIN_RELEASE_MS, Math.round(this.interval * 3));
    }
}
