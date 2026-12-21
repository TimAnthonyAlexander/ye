import type { ImageRef } from "../images/types.ts";

export type MailboxStatus = "queued" | "delivered" | "rejected";

// The user typing in the agent's view, or the parent agent's SendMessage.
export type MailboxSender = "user" | "parent";

export interface MailboxMessage {
    readonly id: string;
    readonly text: string;
    readonly from: MailboxSender;
    readonly images?: readonly ImageRef[];
    readonly queuedAt: number;
    status: MailboxStatus;
    rejection: string;
}

export type EnqueueResult =
    | { readonly ok: true; readonly message: MailboxMessage }
    | { readonly ok: false; readonly error: string };

// The half of a mailbox the pipeline is given: it can take messages out and
// refuse them, never put them in. Messages come from the user's composer or the
// parent's SendMessage; a subagent must not reach a path that writes to its own
// inbox.
export interface MailboxDrain {
    drain(): readonly MailboxMessage[];
    hasQueued(): boolean;
    rejectQueued(reason: string): void;
}

export interface MailboxOptions {
    readonly onDelivered?: (message: MailboxMessage) => void;
}

let seq = 0;

export class SubagentMailbox implements MailboxDrain {
    private readonly log: MailboxMessage[] = [];
    private closedReason = "";
    private readonly onDelivered: ((message: MailboxMessage) => void) | undefined;

    constructor(options: MailboxOptions = {}) {
        this.onDelivered = options.onDelivered;
    }

    enqueue(text: string, from: MailboxSender = "parent"): EnqueueResult {
        const trimmed = text.trim();
        if (trimmed.length === 0) return { ok: false, error: "message is empty" };
        if (this.closedReason.length > 0) {
            return { ok: false, error: `not delivered — ${this.closedReason}` };
        }
        const message: MailboxMessage = {
            id: `steer-${++seq}`,
            text: trimmed,
            from,
            queuedAt: Date.now(),
            status: "queued",
            rejection: "",
        };
        this.log.push(message);
        return { ok: true, message };
    }

    // Everything queued goes out as one message per run of one sender, the way
    // it was shown while it waited; a message never names the wrong sender.
    drain(): readonly MailboxMessage[] {
        const runs: MailboxMessage[][] = [];
        for (const message of this.log) {
            if (message.status !== "queued") continue;
            message.status = "delivered";
            const last = runs[runs.length - 1];
            if (last !== undefined && last[0]!.from === message.from) last.push(message);
            else runs.push([message]);
        }
        const merged = runs.map((run): MailboxMessage => {
            if (run.length === 1) return run[0]!;
            const images = run.flatMap((m) => m.images ?? []);
            return {
                ...run[0]!,
                text: run.map((m) => m.text).join("\n"),
                ...(images.length > 0 ? { images } : {}),
            };
        });
        // Notify only after every message has flipped, so a callback that reads
        // the mailbox back sees one consistent state rather than a half-drain.
        for (const message of merged) this.onDelivered?.(message);
        return merged;
    }

    hasQueued(): boolean {
        return this.log.some((message) => message.status === "queued");
    }

    // ↑ on an empty composer takes everything still queued back out for editing,
    // as the main chat's queue does; it leaves no trace, since it was never read.
    unqueue(): string | null {
        const queued = this.queued();
        if (queued.length === 0) return null;
        for (const message of queued) this.log.splice(this.log.indexOf(message), 1);
        return queued.map((message) => message.text).join("\n");
    }

    rejectQueued(reason: string): void {
        for (const message of this.log) {
            if (message.status !== "queued") continue;
            message.status = "rejected";
            message.rejection = reason;
        }
    }

    close(reason: string): void {
        if (this.closedReason.length > 0) return;
        this.closedReason = reason;
        this.rejectQueued(`not delivered — ${reason}`);
    }

    // A completed agent resumed by SendMessage takes messages again. Messages
    // refused while it was closed stay refused: they were answered as such.
    reopen(): void {
        this.closedReason = "";
    }

    isClosed(): boolean {
        return this.closedReason.length > 0;
    }

    queued(): readonly MailboxMessage[] {
        return this.log.filter((message) => message.status === "queued");
    }

    rejected(): readonly MailboxMessage[] {
        return this.log.filter((message) => message.status === "rejected");
    }

    messages(): readonly MailboxMessage[] {
        return this.log;
    }
}
