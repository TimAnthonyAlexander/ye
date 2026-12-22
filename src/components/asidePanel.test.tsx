import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { render } from "ink";
import { AnimationClockProvider } from "../ui/clock.ts";
import { type Aside, AsidePanel } from "./asidePanel.tsx";

class FakeStdout extends EventEmitter {
    readonly isTTY = false;
    readonly columns = 60;
    frame = "";
    write(chunk: string): boolean {
        this.frame = chunk;
        return true;
    }
}

class KeyStdin extends EventEmitter {
    readonly isTTY = true;
    private pending: string[] = [];
    press(key: string): void {
        this.pending.push(key);
        this.emit("readable");
    }
    read(): string | null {
        return this.pending.shift() ?? null;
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

const mount = (aside: Aside, rows = 40) => {
    const stdout = new FakeStdout();
    const stdin = new KeyStdin();
    let closed = 0;
    const instance = render(
        <AnimationClockProvider>
            <AsidePanel aside={aside} columns={60} rows={rows} onClose={() => (closed += 1)} />
        </AnimationClockProvider>,
        {
            stdout: stdout as unknown as NodeJS.WriteStream,
            stdin: stdin as unknown as NodeJS.ReadStream,
            debug: true,
            patchConsole: false,
            exitOnCtrlC: false,
        },
    );
    return {
        frame: () => Bun.stripANSI(stdout.frame),
        press: async (key: string) => {
            stdin.press(key);
            await Bun.sleep(60);
        },
        closed: () => closed,
        unmount: () => {
            instance.unmount();
            instance.cleanup();
        },
    };
};

const done = (answer: string): Aside => ({
    question: "where are we?",
    answer,
    status: "done",
    error: "",
});

test("shows the question and the answer, and Esc closes it", async () => {
    const panel = mount(done("Halfway: **English** is done."));
    await Bun.sleep(20);
    expect(panel.frame()).toContain("where are we?");
    expect(panel.frame()).toContain("Halfway: English is done.");
    expect(panel.frame()).not.toContain("scroll");
    await panel.press("\x1b");
    expect(panel.closed()).toBe(1);
    panel.unmount();
});

test("an answer taller than the screen allows scrolls inside the panel", async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}.`);
    const panel = mount(done(lines.join("\n")), 24);
    await Bun.sleep(20);
    expect(panel.frame().split("\n").length).toBeLessThanOrEqual(16);
    expect(panel.frame()).toContain("line 8.");
    expect(panel.frame()).not.toContain("line 9.");
    expect(panel.frame()).toContain("12 more");
    await panel.press("\x1b[B");
    expect(panel.frame()).not.toContain("line 1.");
    expect(panel.frame()).toContain("line 9.");
    panel.unmount();
});

test("a failure is shown in the panel", async () => {
    const panel = mount({ question: "q", answer: "", status: "failed", error: "overloaded" });
    await Bun.sleep(20);
    expect(panel.frame()).toContain("No answer: overloaded");
    panel.unmount();
});
