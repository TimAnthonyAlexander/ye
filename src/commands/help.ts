import type { SlashCommand, SlashCommandContext, SlashCommandResult } from "./types.ts";

const KEYS: readonly (readonly [string, string])[] = [
    ["Enter", "send the message"],
    ["Shift+Enter", "insert a newline"],
    ["Tab", "accept a file mention, complete a command, accept a suggestion"],
    ["Esc", "dismiss the mention picker or the suggestion"],
    [
        "↑ / ↓",
        "move between the draft's rows, then prompt history; ↓ past it enters the agent list",
    ],
    ["PgUp / PgDn", "scroll the transcript (the mouse wheel too)"],
    ["drag", "select text and copy it (double-click a word, triple-click a line)"],
    ["Shift+Tab", "switch between AUTO and PLAN (and NORMAL, when it is your default mode)"],
    ["Ctrl+C", "copy a selection, else cancel search, clear input, abort the reply — never exits"],
    ["Ctrl+O", "verbose output: expanded tool groups, full tool results"],
    ["Ctrl+R", "search prompt history across sessions"],
    ["Ctrl+G", "compose the current buffer in $VISUAL / $EDITOR"],
    ["Ctrl+W", "delete the word before the cursor"],
    ["Ctrl+V", "paste the clipboard image as [Image #N] (Cmd+V works where the terminal allows)"],
    ["hold Space", "dictate into the input (set up with /voice)"],
    ['"hey clanker"', "hands-free: say the wake phrase, then your message (/voice-always)"],
    ["!cmd", "run one shell command"],
    ["@", "open the file-mention picker"],
    ["/", "open the command picker"],
];

const KEY_WIDTH = Math.max(...KEYS.map(([key]) => key.length));

export const helpLines = (commands: readonly SlashCommand[]): readonly string[] => {
    const commandLines = commands.map((c) => {
        const aliases =
            c.aliases && c.aliases.length > 0
                ? ` (aliases: ${c.aliases.map((a) => `/${a}`).join(", ")})`
                : "";
        const usage = c.usage ? ` — ${c.usage}` : "";
        return `/${c.name}${usage}${aliases}: ${c.description}`;
    });
    return [
        "Available commands:",
        ...commandLines,
        "",
        "Keybindings:",
        ...KEYS.map(([key, what]) => `  ${key.padEnd(KEY_WIDTH)}  ${what}`),
    ];
};

export const buildHelpCommand = (allCommands: () => readonly SlashCommand[]): SlashCommand => ({
    name: "help",
    description: "List available slash commands and keybindings.",
    execute: (_args: string, ctx: SlashCommandContext): SlashCommandResult => {
        ctx.addSystemMessage(helpLines(allCommands()).join("\n"));
        return { kind: "ok" };
    },
});
