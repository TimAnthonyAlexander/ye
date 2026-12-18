import { spawn, type ChildProcess } from "node:child_process";

// After work stops the inhibitor is held a little longer, so a quick
// follow-up prompt or a permission answer does not race the sleep timer.
export const KEEP_AWAKE_GRACE_MS = 60_000;

const WINDOWS_SCRIPT = (pid: number): string =>
    "Add-Type -Namespace W -Name P -MemberDefinition " +
    `'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);';` +
    `$p=Get-Process -Id ${pid};[void][W.P]::SetThreadExecutionState(0x80000001);$p.WaitForExit()`;

// Every inhibitor watches Ye's pid and exits on its own when Ye dies, even
// on a SIGKILL that runs no exit handler.
export const inhibitorCommand = (
    platform: NodeJS.Platform,
    pid: number,
    has: (bin: string) => boolean,
): readonly string[] | null => {
    if (platform === "darwin") return ["/usr/bin/caffeinate", "-i", "-w", String(pid)];
    if (platform === "linux" && has("systemd-inhibit")) {
        return [
            "systemd-inhibit",
            "--what=idle:sleep",
            "--who=Ye",
            "--why=Ye is working",
            "--mode=block",
            "sh",
            "-c",
            `while kill -0 ${pid} 2>/dev/null; do sleep 5; done`,
        ];
    }
    if (platform === "win32") {
        return ["powershell", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT(pid)];
    }
    return null;
};

let enabled = false;
let child: ChildProcess | null = null;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;
let exitHooked = false;

const stop = (): void => {
    if (releaseTimer !== null) clearTimeout(releaseTimer);
    releaseTimer = null;
    const proc = child;
    child = null;
    if (proc?.pid === undefined) return;
    try {
        if (process.platform === "win32") proc.kill();
        else process.kill(-proc.pid, "SIGTERM");
    } catch {
        // already gone
    }
};

export const setKeepAwakeEnabled = (on: boolean): void => {
    enabled = on;
    if (!on) stop();
};

export const holdAwake = (): void => {
    if (releaseTimer !== null) clearTimeout(releaseTimer);
    releaseTimer = null;
    if (!enabled || child !== null) return;
    const argv = inhibitorCommand(process.platform, process.pid, (bin) => Bun.which(bin) !== null);
    if (argv === null) return;
    const [cmd, ...args] = argv;
    if (cmd === undefined) return;
    let proc: ChildProcess;
    try {
        proc = spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true });
    } catch {
        return;
    }
    proc.on("error", () => undefined);
    proc.on("exit", () => {
        if (child === proc) child = null;
    });
    proc.unref();
    child = proc;
    if (!exitHooked) {
        exitHooked = true;
        process.once("exit", stop);
    }
};

export const releaseAwake = (): void => {
    if (child === null || releaseTimer !== null) return;
    releaseTimer = setTimeout(stop, KEEP_AWAKE_GRACE_MS);
    releaseTimer.unref();
};

export const stopKeepAwake = stop;
