import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { readdir, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

export const OUTPUT_CAP = 32_000;
// A quarter kept from the start, three from the end: a failing build or test
// run says what went wrong last, and the start mostly says what it began.
const HEAD = OUTPUT_CAP / 4;
const TAIL = OUTPUT_CAP - HEAD;
// A runaway command (`yes`, a looping log) must not fill the disk.
const MAX_SAVED_BYTES = 64 * 1024 * 1024;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

const swept = new Set<string>();

// Saved outputs are kept a week; the sweep runs once per directory per process,
// on the first save, and never fails anything.
const sweepOld = (dir: string): void => {
    if (swept.has(dir)) return;
    swept.add(dir);
    void (async () => {
        const cutoff = Date.now() - RETENTION_MS;
        for (const name of await readdir(dir).catch(() => [] as string[])) {
            const path = join(dir, name);
            const info = await stat(path).catch(() => null);
            if (info !== null && info.mtimeMs < cutoff) await unlink(path).catch(() => {});
        }
    })();
};

const formatSize = (bytes: number): string => {
    if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
    const kb = bytes / 1024;
    return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.round(kb)} KB`;
};

const newlinesIn = (text: string): number => {
    let n = 0;
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n += 1;
    return n;
};

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

// The kept start ends after a line break when that keeps more than half of it,
// otherwise at the limit, never between the halves of a surrogate pair.
const cutHead = (head: string): string => {
    const lineEnd = head.lastIndexOf("\n") + 1;
    if (lineEnd > head.length / 2) return head.slice(0, lineEnd);
    return isHighSurrogate(head.charCodeAt(head.length - 1)) ? head.slice(0, -1) : head;
};

// `tail` carries one char of context before the part that may be shown.
const cutTail = (tail: string): { shown: string; atLineStart: boolean } => {
    const body = tail.slice(1);
    if (tail[0] === "\n") return { shown: body, atLineStart: true };
    const lineStart = body.indexOf("\n") + 1;
    if (lineStart > 0 && lineStart < body.length / 2) {
        return { shown: body.slice(lineStart), atLineStart: true };
    }
    return {
        shown: isLowSurrogate(body.charCodeAt(0)) ? body.slice(1) : body,
        atLineStart: false,
    };
};

// One stream of a command's output. Everything is kept while it fits in
// OUTPUT_CAP chars; past that only its start and its end stay in memory,
// and the raw bytes go to a file the model can Read or Grep, so the error at
// the end of a long build log is never the part that is lost.
export class OutputCapture {
    private text = "";
    private head = "";
    private tail = "";
    private overflowed = false;
    private totalBytes = 0;
    private newlines = 0;
    private lastChar = "";
    private pending: Uint8Array[] = [];
    private fd: number | null = null;
    private savedBytes = 0;
    private saveError: string | null = null;
    private finished = false;
    private readonly decoder = new TextDecoder();

    // `savePath` null means nowhere to save (tests); the note then says so.
    constructor(private readonly savePath: string | null) {}

    push(chunk: Uint8Array): void {
        if (this.finished || chunk.length === 0) return;
        this.totalBytes += chunk.length;
        this.save(chunk);
        this.addText(this.decoder.decode(chunk, { stream: true }));
    }

    finish(): void {
        if (this.finished) return;
        this.addText(this.decoder.decode());
        this.finished = true;
        this.pending = [];
        this.closeFile();
    }

    render(): string {
        if (!this.overflowed) return this.text;
        const start = cutHead(this.head);
        const { shown: end, atLineStart } = cutTail(this.tail);
        const total = this.newlines + (this.lastChar !== "\n" ? 1 : 0);
        const first = newlinesIn(start) + 1;
        const endLines = newlinesIn(end) + (end.length > 0 && !end.endsWith("\n") ? 1 : 0);
        const last = total - endLines + (atLineStart ? 0 : 1);
        const partly = !start.endsWith("\n") || !atLineStart;
        const range = first >= last ? `line ${first}` : `lines ${first}-${last}`;
        const cut = Math.max(
            0,
            this.totalBytes - Buffer.byteLength(start) - Buffer.byteLength(end),
        );
        const note = `[${partly ? "part of " : ""}${range} of ${total} cut (${formatSize(cut)}); ${this.savedNote()}]`;
        return `${start.replace(/\n$/, "")}\n${note}\n${end}`;
    }

    private savedNote(): string {
        if (this.savePath === null) return "the full output was not saved";
        if (this.saveError !== null) return `the full output could not be saved: ${this.saveError}`;
        const where =
            this.savedBytes < this.totalBytes
                ? `the first ${formatSize(this.savedBytes)} of the full output saved to ${this.savePath}`
                : `full output saved to ${this.savePath}`;
        return `${where}; Grep it, or Read it with offset/limit`;
    }

    private addText(text: string): void {
        if (text === "") return;
        this.newlines += newlinesIn(text);
        this.lastChar = text[text.length - 1]!;
        if (this.overflowed) {
            this.tail = (this.tail + text).slice(-(TAIL + 1));
            return;
        }
        this.text += text;
        if (this.text.length <= OUTPUT_CAP) return;
        this.overflowed = true;
        this.head = this.text.slice(0, HEAD);
        this.tail = this.text.slice(-(TAIL + 1));
        this.text = "";
        this.openFile();
    }

    private save(chunk: Uint8Array): void {
        if (this.savePath === null || this.saveError !== null) return;
        if (this.fd === null) {
            if (!this.overflowed) this.pending.push(chunk);
            return;
        }
        this.write(chunk);
    }

    private openFile(): void {
        const pending = this.pending;
        this.pending = [];
        if (this.savePath === null) return;
        try {
            mkdirSync(dirname(this.savePath), { recursive: true });
            this.fd = openSync(this.savePath, "w", 0o600);
            sweepOld(dirname(this.savePath));
        } catch (e) {
            this.saveError = e instanceof Error ? e.message.split("\n")[0]! : String(e);
            return;
        }
        for (const chunk of pending) this.write(chunk);
    }

    private write(chunk: Uint8Array): void {
        if (this.fd === null) return;
        const room = MAX_SAVED_BYTES - this.savedBytes;
        if (room <= 0) return;
        const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
        try {
            writeSync(this.fd, part);
            this.savedBytes += part.length;
        } catch (e) {
            this.saveError = e instanceof Error ? e.message.split("\n")[0]! : String(e);
            this.closeFile();
        }
    }

    private closeFile(): void {
        if (this.fd === null) return;
        try {
            closeSync(this.fd);
        } catch {
            // The bytes written so far are what the file holds either way.
        }
        this.fd = null;
    }
}

let sequence = 0;

// One file per stream: <dir>/<time>-<n>-stdout.log. Null dir means no saving.
export const capturePair = (
    dir: string | null,
    label: string,
): { readonly stdout: OutputCapture; readonly stderr: OutputCapture } => {
    const base =
        dir === null ? null : join(dir, `${Date.now()}-${process.pid}-${++sequence}-${label}`);
    return {
        stdout: new OutputCapture(base === null ? null : `${base}-stdout.log`),
        stderr: new OutputCapture(base === null ? null : `${base}-stderr.log`),
    };
};

export const pump = async (
    stream: ReadableStream<Uint8Array>,
    capture: OutputCapture,
    onChunk?: () => void,
): Promise<void> => {
    const reader = stream.getReader();
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            capture.push(value);
            onChunk?.();
        }
    } finally {
        capture.finish();
        onChunk?.();
    }
};
