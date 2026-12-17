export interface ClipboardTool {
    readonly cmd: readonly string[];
    readonly label: string;
}

export const clipboardTool = (): ClipboardTool | null => {
    switch (process.platform) {
        case "darwin":
            return { cmd: ["pbcopy"], label: "pbcopy" };
        case "win32":
            return { cmd: ["clip"], label: "clip" };
        case "linux":
            return process.env.WAYLAND_DISPLAY
                ? { cmd: ["wl-copy"], label: "wl-copy" }
                : { cmd: ["xclip", "-selection", "clipboard"], label: "xclip" };
        default:
            return null;
    }
};

const pipeTo = async (cmd: readonly string[], text: string): Promise<void> => {
    const proc = Bun.spawn(cmd as string[], { stdin: "pipe", stdout: "ignore", stderr: "pipe" });
    proc.stdin.write(text);
    await proc.stdin.end();
    const code = await proc.exited;
    if (code !== 0) {
        const stderr = await new Response(proc.stderr).text();
        throw new Error(stderr.trim() || `${cmd[0]} exited with code ${code}`);
    }
};

export const writeClipboard = (text: string, tool: ClipboardTool): Promise<void> =>
    pipeTo(tool.cmd, text);

export const osc52 = (text: string): string =>
    `\x1b]52;c;${Buffer.from(text, "utf8").toString("base64")}\x07`;

// Over SSH the local tool would fill the remote machine's clipboard, so the
// terminal is asked to do it instead (OSC 52). Locally the native tool is
// surer: not every terminal honours OSC 52, and iTerm2 refuses it by default.
export const copyToClipboard = async (text: string): Promise<void> => {
    if (process.env.TMUX) void pipeTo(["tmux", "load-buffer", "-w", "-"], text).catch(() => {});
    const remote = Boolean(process.env.SSH_TTY || process.env.SSH_CONNECTION);
    const tool = remote ? null : clipboardTool();
    if (tool !== null) {
        try {
            await writeClipboard(text, tool);
            return;
        } catch {
            // A missing xclip or wl-copy falls through to the terminal.
        }
    }
    process.stdout.write(osc52(text));
};
