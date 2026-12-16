import { EventEmitter } from "node:events";
import { render } from "ink";
import type { ReactElement } from "react";

class FakeStdout extends EventEmitter {
    readonly isTTY = false;
    frame = "";
    constructor(readonly columns: number) {
        super();
    }
    write(chunk: string): boolean {
        this.frame = chunk;
        return true;
    }
}

export interface MountedFrame {
    readonly frame: () => string;
    readonly unmount: () => void;
}

// Mounts one element the way Ink would draw it at `columns` wide. Debug mode
// makes Ink write the whole frame synchronously on each commit, so the last
// write is always the current frame.
export const mountFrame = (node: ReactElement, columns: number): MountedFrame => {
    const stdout = new FakeStdout(columns);
    const instance = render(node, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
    });
    return {
        frame: () => stdout.frame,
        unmount: () => {
            instance.unmount();
            instance.cleanup();
        },
    };
};

export const renderFrame = (node: ReactElement, columns: number): string => {
    const mounted = mountFrame(node, columns);
    const frame = mounted.frame();
    mounted.unmount();
    return frame;
};
