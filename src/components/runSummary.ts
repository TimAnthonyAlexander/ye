import type { ToolCallEntry } from "./toolCall.tsx";
import { getMcpTool } from "../mcp/manager.ts";
import { isMcpToolName } from "../mcp/tools.ts";
import { cellWidth, cutEnd } from "../ui/textWidth.ts";
import { displayToolName, resultSize, summarizeArgs } from "./toolSummary.ts";

// Calls a reader skims past: they look, they don't change anything. A run of
// them collapses to one line; everything else keeps a line of its own.
export const ROUTINE: ReadonlySet<string> = new Set([
    "Read",
    "Glob",
    "Grep",
    "Bash",
    "BashOutput",
    "WebSearch",
    "WebFetch",
    "Definition",
    "References",
    "SymbolSearch",
    "Diagnostics",
    "TaskOutput",
]);

// An MCP tool is routine only when its server marks it readOnlyHint, so an
// update_task never hides in a count. Before the server connects (a resume)
// nothing is known and the call keeps its own line.
const isRoutine = (name: string): boolean =>
    ROUTINE.has(name) ||
    (isMcpToolName(name) && getMcpTool(name)?.annotations.readOnlyHint === true);

// A routine call still leaves a run when hiding it in a count would hide a
// failure (a refusal, a thrown error or a non-zero Bash exit) or a question
// the user was asked about it.
export const joinsRun = (entry: ToolCallEntry): boolean =>
    isRoutine(entry.name) &&
    entry.status !== "error" &&
    entry.prompted !== true &&
    resultSize(entry.name, entry.args, entry.result)?.tone !== "danger";

interface Verb {
    readonly key: string;
    readonly phrase: (n: number) => string;
    readonly live: string;
}

const counted =
    (verb: string, one: string, many: string = `${one}s`) =>
    (n: number): string =>
        `${verb} ${n} ${n === 1 ? one : many}`;

const times =
    (phrase: string) =>
    (n: number): string =>
        n === 1 ? phrase : `${phrase} ${n}×`;

const LOOKUP: Verb = {
    key: "lookup",
    phrase: counted("looked up", "symbol"),
    live: "Looking up",
};
const OUTPUT: Verb = { key: "output", phrase: counted("read", "output"), live: "Reading output" };

const VERBS: Readonly<Record<string, Verb>> = {
    Read: { key: "Read", phrase: counted("read", "file"), live: "Reading" },
    Grep: { key: "Grep", phrase: counted("searched", "pattern"), live: "Searching" },
    Glob: { key: "Glob", phrase: counted("listed", "pattern"), live: "Listing" },
    Bash: { key: "Bash", phrase: counted("ran", "shell command"), live: "Running" },
    WebSearch: {
        key: "WebSearch",
        phrase: times("searched the web"),
        live: "Searching the web for",
    },
    WebFetch: { key: "WebFetch", phrase: counted("fetched", "page"), live: "Fetching" },
    Definition: LOOKUP,
    References: LOOKUP,
    SymbolSearch: LOOKUP,
    Diagnostics: {
        key: "Diagnostics",
        phrase: times("checked diagnostics"),
        live: "Checking diagnostics",
    },
    BashOutput: OUTPUT,
    TaskOutput: OUTPUT,
};

// `Called tola:get_task 10×`: one count per MCP tool, under its display name.
const mcpVerb = (name: string): Verb => {
    const shown = displayToolName(name);
    return { key: name, phrase: times(`called ${shown}`), live: `Calling ${shown}` };
};

const verbFor = (name: string): Verb | undefined =>
    VERBS[name] ?? (isMcpToolName(name) ? mcpVerb(name) : undefined);

const verbOf = (name: string): Verb => verbFor(name)!;

// `Reading src/app.tsx`: one plain line for a call, for the terminal's status.
export const toolStatusLine = (name: string, args: unknown): string => {
    const arg = summarizeArgs(name, args);
    const verb = verbFor(name)?.live ?? name;
    return arg.length > 0 ? `${verb} ${arg}` : verb;
};

const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

// `Read 3 files · searched 2 patterns`: one count per verb, in the order each
// verb first appeared, so the line reads in the order the work happened.
export const runSummary = (entries: readonly ToolCallEntry[]): string => {
    const counts = new Map<string, { verb: Verb; n: number }>();
    for (const entry of entries) {
        const verb = verbOf(entry.name);
        const seen = counts.get(verb.key);
        if (seen) seen.n += 1;
        else counts.set(verb.key, { verb, n: 1 });
    }
    return capitalise([...counts.values()].map(({ verb, n }) => verb.phrase(n)).join(" · "));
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
    const verb = verbOf(current.name).live;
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
