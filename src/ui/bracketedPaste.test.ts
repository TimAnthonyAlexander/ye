import { expect, test } from "bun:test";
import { render, useInput } from "ink";
import { EventEmitter } from "node:events";
import { createElement } from "react";
import { scanPastes, wrapPaste } from "./bracketedPaste.ts";

const S = "\x1b[200~";
const E = "\x1b[201~";

test("input without a paste is left to the other rewrites", () => {
    expect(scanPastes("abc")).toEqual({ kind: "none" });
});

test("a complete paste loses its markers", () => {
    expect(scanPastes(`${S}/tmp/a.png${E}`)).toEqual({
        kind: "done",
        output: "/tmp/a.png",
        emptyPastes: 0,
    });
});

test("an empty paste is counted and leaves no text", () => {
    expect(scanPastes(`${S}${E}`)).toEqual({ kind: "done", output: "", emptyPastes: 1 });
});

test("keys around a paste survive", () => {
    expect(scanPastes(`x${S}hi${E}y`)).toEqual({ kind: "done", output: "xhiy", emptyPastes: 0 });
});

test("a paste still missing its end marker waits", () => {
    expect(scanPastes(`${S}half of it`)).toEqual({ kind: "wait" });
});

test("two pastes in one chunk", () => {
    expect(scanPastes(`${S}a${E}${S}${E}`)).toEqual({ kind: "done", output: "a", emptyPastes: 1 });
});

class ChunkStdin extends EventEmitter {
    readonly isTTY = true;
    private queue: string[] = [];
    feed(chunk: string): void {
        this.queue.push(chunk);
        this.emit("readable");
    }
    read(): string | null {
        return this.queue.shift() ?? null;
    }
    setRawMode(): this {
        return this;
    }
    setEncoding(): this {
        return this;
    }
    ref(): this {
        return this;
    }
    unref(): this {
        return this;
    }
}

class NullStdout extends EventEmitter {
    readonly isTTY = false;
    readonly columns = 80;
    write(): boolean {
        return true;
    }
}

test("a wrapped paste reaches useInput as one input, escapes and backspaces included", async () => {
    const inputs: string[] = [];
    const Probe = () => {
        useInput((input) => {
            inputs.push(input);
        });
        return null;
    };
    const stdin = new ChunkStdin();
    const instance = render(createElement(Probe), {
        stdin: stdin as unknown as NodeJS.ReadStream,
        stdout: new NullStdout() as unknown as NodeJS.WriteStream,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
    });
    await Bun.sleep(0);
    const text = "line one\nesc \x1b[31mred\x1b[0m and del \x7f end";
    stdin.feed(wrapPaste(text));
    await Bun.sleep(0);
    instance.unmount();
    instance.cleanup();
    expect(inputs).toEqual([text]);
});
