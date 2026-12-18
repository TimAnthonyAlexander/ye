import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Frame } from "./frames.ts";
import { checkWake, type WakeCheck, type WakeSettings } from "./wake.ts";

export interface WakeTestResult {
    readonly text: string;
    readonly check: WakeCheck;
    // From the first word heard to the phrase closing; null when it was
    // already open as the test started.
    readonly seconds: number | null;
}

export interface WakeTestSummary {
    // Phrases with words in them, and how many of those woke.
    readonly phrases: number;
    readonly woke: number;
    // Wake phrases heard in all, counting two in one phrase as two.
    readonly hits: number;
    readonly last: WakeTestResult | null;
}

const clock = (at: Date): string => at.toTimeString().slice(0, 8);

export const describeResult = (result: WakeTestResult): string => {
    const { text, check } = result;
    if (text.length === 0) return "· noise, no words";
    if (check.hits > 0)
        return `✓ "${text}"${check.hits > 1 ? ` · ${check.hits} wake phrases` : ""}`;
    const closest =
        check.closest === null
            ? ""
            : ` · closest "${check.closest.words}", ${check.closest.off} letters off`;
    return `✗ "${text}"${closest}`;
};

// /voice-always test: every phrase the recognizer finishes is checked for the
// wake phrase and logged, so misses can be read back as the words it heard.
export class WakeTest {
    readonly results: WakeTestResult[] = [];
    private base: number | null = null;
    private openedAt: number | null = null;

    constructor(
        private readonly settings: WakeSettings,
        readonly logPath: string,
        wakeText: string,
    ) {
        mkdirSync(dirname(logPath), { recursive: true });
        writeFileSync(
            logPath,
            `wake test started ${new Date().toISOString()} · wake phrases: ${wakeText}\n`,
        );
    }

    // The phrases this frame finished, checked.
    frame(frame: Frame, now: number = Date.now()): readonly WakeTestResult[] {
        this.base ??= frame.sentences.length;
        const fresh: WakeTestResult[] = [];
        for (let i = this.base; i < frame.sentences.length; i++) {
            const text = frame.sentences[i] ?? "";
            const result: WakeTestResult = {
                text,
                check: checkWake(text, this.settings),
                seconds: this.openedAt === null ? null : (now - this.openedAt) / 1000,
            };
            this.openedAt = null;
            fresh.push(result);
            this.results.push(result);
            const took = result.seconds === null ? "" : ` (${result.seconds.toFixed(1)}s)`;
            appendFileSync(
                this.logPath,
                `${clock(new Date(now))}  ${describeResult(result)}${took}\n`,
            );
        }
        this.base = frame.sentences.length;
        if (frame.partial === "") this.openedAt = null;
        else this.openedAt ??= now;
        return fresh;
    }

    summary(): WakeTestSummary {
        const spoken = this.results.filter((r) => r.text.length > 0);
        return {
            phrases: spoken.length,
            woke: spoken.filter((r) => r.check.hits > 0).length,
            hits: spoken.reduce((sum, r) => sum + r.check.hits, 0),
            last: this.results.at(-1) ?? null,
        };
    }

    finish(): WakeTestSummary {
        const summary = this.summary();
        appendFileSync(
            this.logPath,
            `wake test ended ${new Date().toISOString()} · ${summaryLine(summary)}\n`,
        );
        return summary;
    }
}

export const summaryLine = (summary: WakeTestSummary): string =>
    `woke on ${summary.woke} of ${summary.phrases} phrases · ${summary.hits} wake phrases heard`;

let active: WakeTest | null = null;
const listeners = new Set<() => void>();
const notify = (): void => {
    for (const listener of listeners) listener();
};

export const activeWakeTest = (): WakeTest | null => active;

export const startWakeTest = (test: WakeTest): void => {
    active = test;
    notify();
};

export const stopWakeTest = (): WakeTest | null => {
    const test = active;
    active = null;
    if (test !== null) notify();
    return test;
};

export const onWakeTestChange = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};
