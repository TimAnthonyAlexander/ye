import { existsSync } from "node:fs";

const MAC_SOUND = "/System/Library/Sounds/Tink.aiff";
const LINUX_SOUND = "/usr/share/sounds/freedesktop/stereo/message.oga";

const play = (cmd: readonly string[]): void => {
    Bun.spawn([...cmd], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
};

// Played when the wake phrase is heard; the terminal bell where no sound
// player is found.
export const playWakeSound = (): void => {
    try {
        if (process.platform === "darwin" && existsSync(MAC_SOUND)) {
            play(["afplay", MAC_SOUND]);
            return;
        }
        const paplay = Bun.which("paplay");
        if (paplay !== null && existsSync(LINUX_SOUND)) {
            play([paplay, LINUX_SOUND]);
            return;
        }
    } catch {
        // Fall through to the bell.
    }
    process.stdout.write("\x07");
};
