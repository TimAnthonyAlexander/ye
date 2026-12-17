import type { Event } from "../pipeline/events.ts";

// A call shorter than this from first token to usage arrived whole (a batch
// call, or a reply of a few tokens) and says nothing about speed.
const MIN_CALL_MS = 250;
// Below this much generation across the chain the figure is noise.
const MIN_TOTAL_MS = 1000;

// Output tokens per second of generation only: each model call is timed from
// its first streamed token to its usage event, so time to first token and tool
// runs stay out of it.
export class GenerationSpeed {
    private tokens = 0;
    private ms = 0;
    private firstAt: number | null = null;

    observe(evt: Event, now: number = Date.now()): void {
        switch (evt.type) {
            case "turn.start":
                this.firstAt = null;
                return;
            case "model.text":
            case "model.reasoning":
            case "model.toolCall.starting":
                this.firstAt ??= now;
                return;
            case "model.usage": {
                if (this.firstAt !== null && now - this.firstAt >= MIN_CALL_MS) {
                    this.ms += now - this.firstAt;
                    this.tokens += evt.usage.outputTokens;
                }
                this.firstAt = null;
                return;
            }
            default:
                return;
        }
    }

    perSecond(): number | null {
        if (this.ms < MIN_TOTAL_MS || this.tokens === 0) return null;
        return Math.round(this.tokens / (this.ms / 1000));
    }
}
