import type { ToolCallEntry } from "./toolCall.tsx";
import { isMcpToolName } from "../mcp/tools.ts";
import { cellWidth, cutEnd } from "../ui/textWidth.ts";
import { displayToolName, resultSize, summarizeArgs } from "./toolSummary.ts";

// Every call joins a run unless Ctrl+O asked for one line per call. A failed
// call is the exception while it is the newest thing in the transcript, so its
// ✗ shows until the model moves on; after that it is a count like the rest.
export const joinsRun = (entry: ToolCallEntry, isLast: boolean): boolean =>
    entry.showOutput !== true && !(isLast && failure(entry) !== null);

type Failure = "failed" | "denied" | "blocked";

// A refusal, a thrown error, or a Bash that exited non-zero.
const failure = (entry: ToolCallEntry): Failure | null => {
    if (entry.status === "error") return entry.refusal ?? "failed";
    return resultSize(entry.name, entry.args, entry.result)?.tone === "danger" ? "failed" : null;
};

interface Noun {
    readonly key: string;
    readonly one: string;
    readonly many: string;
    readonly live: string;
}

const noun = (key: string, one: string, live: string, many = `${one}s`): Noun => ({
    key,
    one,
    many,
    live,
});

const LOOKUP = noun("lookup", "lookup", "Looking up");
const OUTPUT = noun("output", "output", "Reading output");
const STOP = noun("stop", "stop", "Stopping");
const MEMORY = noun("memory", "memory update", "Updating memory");
const PLAN = noun("plan", "mode switch", "Switching mode", "mode switches");

const NOUNS: Readonly<Record<string, Noun>> = {
    Read: noun("Read", "read", "Reading"),
    Grep: noun("Grep", "search", "Searching", "searches"),
    Glob: noun("Glob", "glob", "Listing"),
    Bash: noun("Bash", "command", "Running"),
    Edit: noun("Edit", "edit", "Editing"),
    Write: noun("Write", "write", "Writing"),
    WebSearch: noun("WebSearch", "web search", "Searching the web for", "web searches"),
    WebFetch: noun("WebFetch", "fetch", "Fetching", "fetches"),
    Definition: LOOKUP,
    References: LOOKUP,
    SymbolSearch: LOOKUP,
    Diagnostics: noun("Diagnostics", "check", "Checking diagnostics"),
    BashOutput: OUTPUT,
    TaskOutput: OUTPUT,
    Task: noun("Task", "agent", "Running agent"),
    SendMessage: noun("SendMessage", "message", "Messaging"),
    TodoWrite: noun("TodoWrite", "todo update", "Updating todos"),
    AskUserQuestion: noun("AskUserQuestion", "question", "Asking"),
    Skill: noun("Skill", "skill", "Loading skill"),
    Monitor: noun("Monitor", "monitor", "Starting monitor"),
    ScheduleWakeup: noun("ScheduleWakeup", "wakeup", "Scheduling wakeup"),
    KillShell: STOP,
    KillAgent: STOP,
    KillMonitor: STOP,
    TaskStop: STOP,
    SaveMemory: MEMORY,
    ForgetMemory: MEMORY,
    SessionSearch: noun(
        "SessionSearch",
        "session search",
        "Searching past sessions for",
        "session searches",
    ),
    EnterPlanMode: PLAN,
    ExitPlanMode: PLAN,
    Transcribe: noun("Transcribe", "transcription", "Transcribing"),
    Speak: noun("Speak", "speech file", "Speaking into"),
};

// `10 tola:get_task calls`: one count per MCP tool, under its display name.
const nounFor = (name: string): Noun => {
    const known = NOUNS[name];
    if (known) return known;
    const shown = isMcpToolName(name) ? displayToolName(name) : name;
    return noun(name, `${shown} call`, `Calling ${shown}`);
};

// `Reading src/app.tsx`: one plain line for a call, for the terminal's status.
export const toolStatusLine = (name: string, args: unknown): string => {
    const arg = summarizeArgs(name, args);
    const verb = nounFor(name).live;
    return arg.length > 0 ? `${verb} ${arg}` : verb;
};

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// `1 command, 2 edits, 1 read`: one count per kind of call, in the order each
// kind first appeared, so the line reads in the order the work happened.
export const runSummary = (entries: readonly ToolCallEntry[]): string => {
    const counts = new Map<string, { noun: Noun; n: number }>();
    for (const entry of entries) {
        const kind = nounFor(entry.name);
        const seen = counts.get(kind.key);
        if (seen) seen.n += 1;
        else counts.set(kind.key, { noun: kind, n: 1 });
    }
    return [...counts.values()].map(({ noun: k, n }) => count(n, k.one, k.many)).join(", ");
};

// `2 failed · 1 denied`, or empty when every call went through.
export const runFailures = (entries: readonly ToolCallEntry[]): string => {
    const counts = new Map<Failure, number>();
    for (const entry of entries) {
        const kind = failure(entry);
        if (kind !== null) counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    return [...counts.entries()].map(([kind, n]) => `${n} ${kind}`).join(" · ");
};

// The call a live run line describes: the newest one still running, else the
// newest one.
export const currentEntry = (entries: readonly ToolCallEntry[]): ToolCallEntry => {
    for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i]!.status === "running") return entries[i]!;
    }
    return entries[entries.length - 1]!;
};

export interface LiveRunLine {
    readonly phrase: string;
    readonly tail: string;
}

// `Reading src/app.tsx…` and, dim after it, the run so far. The summary is
// kept whole and the argument is what gets cut, as on a single tool line;
// only a summary too wide for the line on its own is cut itself.
export const liveRunLine = (
    entries: readonly ToolCallEntry[],
    width: number,
    leadWidth: number,
): LiveRunLine => {
    const current = currentEntry(entries);
    const verb = nounFor(current.name).live;
    const arg = summarizeArgs(current.name, current.args);
    const summary = runSummary(entries);
    const room = width - leadWidth;
    const bare = `${verb}…`;
    const tailRoom = room - cellWidth(bare) - 3;
    const tail = tailRoom >= 8 ? cutEnd(summary, tailRoom) : "";
    const tailWidth = tail.length > 0 ? 3 + cellWidth(tail) : 0;
    const argRoom = room - cellWidth(verb) - 2 - tailWidth;
    const phrase =
        arg.length > 0 && argRoom >= 4 ? `${verb} ${cutEnd(arg, argRoom)}…` : cutEnd(bare, room);
    return { phrase, tail };
};
