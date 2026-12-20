import { homedir } from "node:os";
import { join } from "node:path";

// YE_HOME gives a Ye its own folder instead of ~/.ye: config, sessions, memory and all
// else it keeps. An app that ships Ye (Hey Timothy) runs it that way, so it never reads
// or writes the user's own setup.
export const CONFIG_DIR = process.env["YE_HOME"] || join(homedir(), ".ye");
export const CONFIG_FILE = join(CONFIG_DIR, "config.json");
