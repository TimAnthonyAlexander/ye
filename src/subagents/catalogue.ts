import type { ReasoningEffort } from "../config/index.ts";
import type { Message } from "../providers/index.ts";
import { loadCustomAgents } from "./custom/load.ts";
import { copyForkHistory } from "./forkSeed.ts";
import { EXPLORE_TOOLS, exploreSystemPrompt, thoroughnessHint } from "./kinds/explore.ts";
import { forkTaskMessage } from "./kinds/fork.ts";
import { GENERAL_TOOLS, generalSystemPrompt } from "./kinds/general.ts";
import { VERIFICATION_TOOLS, verificationSystemPrompt } from "./kinds/verification.ts";
import { buildCustomAgentPrompt } from "./systemPrompts.ts";
import { SubagentError, type AgentSource, type SubagentSpec } from "./types.ts";

export interface AgentEntry {
    readonly name: string;
    readonly description: string;
    readonly source: AgentSource;
    readonly tools: readonly string[];
    // fork: the tools are whatever the parent's request had, not a fixed list.
    readonly inheritsTools?: boolean;
    // Only a markdown agent can carry its own budget; everything else gets
    // maxTurns.subagent unless the Task call names one.
    readonly maxTurns?: number;
    readonly path: string | null;
    readonly model?: string;
    readonly body?: string;
    readonly effort?: ReasoningEffort;
    readonly omitClaudeMd?: boolean;
}

export interface AgentCatalogue {
    readonly root: string;
    readonly byName: ReadonlyMap<string, AgentEntry>;
    readonly list: readonly AgentEntry[];
}

// The widest surface a markdown-declared agent can reach: the union of what the
// built-in kinds may use. Task is excluded unconditionally — a subagent that
// could call Task could spawn subagents forever.
export const CUSTOM_AGENT_TOOL_CEILING: readonly string[] = [
    ...new Set([...EXPLORE_TOOLS, ...GENERAL_TOOLS, ...VERIFICATION_TOOLS]),
].filter((name) => name !== "Task");

export const intersectTools = (
    declared: readonly string[],
    ceiling: readonly string[],
): readonly string[] => declared.filter((name) => ceiling.includes(name));

const builtinEntries = (): readonly AgentEntry[] => [
    {
        name: "explore",
        description: "Read-only codebase search. Returns a written summary.",
        source: "builtin",
        tools: EXPLORE_TOOLS,
        path: null,
    },
    {
        name: "general",
        description: "Full subagent toolset, AUTO mode, fresh context.",
        source: "builtin",
        tools: GENERAL_TOOLS,
        path: null,
    },
    {
        name: "verification",
        description: "Adversarial post-change verification (typecheck, tests, diff).",
        source: "builtin",
        tools: VERIFICATION_TOOLS,
        path: null,
    },
    {
        name: "fork",
        description:
            "Starts from a copy of this conversation, with the same system prompt, tools and model, so it reuses the prompt cache.",
        source: "builtin",
        tools: [],
        inheritsTools: true,
        path: null,
    },
];

export const buildAgentCatalogue = (projectRoot: string): AgentCatalogue => {
    const byName = new Map<string, AgentEntry>();
    for (const agent of loadCustomAgents(projectRoot)) {
        byName.set(agent.name, {
            name: agent.name,
            description: agent.description,
            source: agent.source,
            tools:
                agent.tools !== undefined
                    ? intersectTools(agent.tools, CUSTOM_AGENT_TOOL_CEILING)
                    : CUSTOM_AGENT_TOOL_CEILING,
            ...(agent.maxTurns !== undefined ? { maxTurns: agent.maxTurns } : {}),
            path: agent.path,
            ...(agent.model !== undefined ? { model: agent.model } : {}),
            ...(agent.effort !== undefined ? { effort: agent.effort } : {}),
            ...(agent.omitClaudeMd !== undefined ? { omitClaudeMd: agent.omitClaudeMd } : {}),
            body: agent.body,
        });
    }
    // Built-ins land last so no markdown file can shadow one.
    for (const entry of builtinEntries()) byName.set(entry.name, entry);

    return {
        root: projectRoot,
        byName,
        list: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)),
    };
};

let cache: AgentCatalogue | null = null;

export const getAgentCatalogue = (projectRoot: string = process.cwd()): AgentCatalogue => {
    if (cache !== null && cache.root === projectRoot) return cache;
    cache = buildAgentCatalogue(projectRoot);
    return cache;
};

export const resetAgentCatalogue = (): void => {
    cache = null;
};

export const listAgents = (projectRoot?: string): readonly AgentEntry[] =>
    getAgentCatalogue(projectRoot).list;

export const isKnownKind = (kind: unknown, projectRoot?: string): kind is string =>
    typeof kind === "string" && getAgentCatalogue(projectRoot).byName.has(kind);

// Claude Code's built-in agent names for the same two agents Ye has. Applied
// only when the name given is not itself a catalogue entry, so a markdown agent
// that claims one of these names still wins.
const KIND_SYNONYMS: Readonly<Record<string, string>> = {
    "general-purpose": "general",
    general_purpose: "general",
};

// A kind that differs from a real one only in case, separators or Claude Code's
// spelling names that agent. Anything else is returned unchanged, so the caller
// still reports it as unknown.
export const resolveKind = (kind: string, projectRoot?: string): string => {
    const { byName } = getAgentCatalogue(projectRoot);
    if (byName.has(kind)) return kind;
    const key = kind.toLowerCase().replace(/[-_\s]/g, "");
    const synonym = KIND_SYNONYMS[kind.toLowerCase()];
    if (synonym !== undefined && byName.has(synonym)) return synonym;
    for (const name of byName.keys()) {
        if (name.toLowerCase().replace(/[-_\s]/g, "") === key) return name;
    }
    return kind;
};

export const unknownKindError = (kind: unknown, projectRoot?: string): string => {
    const valid = listAgents(projectRoot)
        .map((a) => a.name)
        .join(", ");
    return `unknown subagent kind: ${String(kind)}. Valid kinds: ${valid}`;
};

export interface ResolvedAgent {
    // A fork's is the parent's system blocks as sent; every other kind has one.
    readonly systemPrompt: string | readonly string[];
    readonly allowedTools: readonly string[];
    readonly maxTurns: number;
    readonly userPrompt: string;
    readonly seedHistory: readonly Message[];
    readonly model?: string;
    readonly effort?: ReasoningEffort;
    // Custom agents get the project notes hierarchy appended to their prompt, as
    // Claude Code's do, unless the file sets `omitClaudeMd`. Built-ins never do:
    // their prompts are written to stand alone, and the notes are the biggest
    // single block a subagent would otherwise pay for on every turn.
    readonly includeNotes: boolean;
}

// Hard ceiling on a model-chosen budget. A runaway agent with no human watching
// is the one thing the turn count still guards against.
export const MAX_SUBAGENT_TURNS = 500;

export const resolveAgent = (
    spec: SubagentSpec,
    cwd: string,
    defaultBudget: number,
): ResolvedAgent => {
    const entry = getAgentCatalogue(cwd).byName.get(spec.kind);
    if (entry === undefined) {
        throw new SubagentError(unknownKindError(spec.kind, cwd));
    }

    const base = {
        allowedTools: entry.tools,
        maxTurns: Math.min(spec.maxTurns ?? entry.maxTurns ?? defaultBudget, MAX_SUBAGENT_TURNS),
        userPrompt: spec.prompt,
        seedHistory: [] as readonly Message[],
        includeNotes: false,
    };

    if (entry.source !== "builtin") {
        return {
            ...base,
            systemPrompt: buildCustomAgentPrompt(entry.body ?? "", cwd, entry.tools),
            includeNotes: entry.omitClaudeMd !== true,
            ...(entry.model !== undefined ? { model: entry.model } : {}),
            ...(entry.effort !== undefined ? { effort: entry.effort } : {}),
        };
    }

    switch (entry.name) {
        case "explore": {
            const hint = thoroughnessHint(spec.options?.thoroughness);
            const prompt = exploreSystemPrompt(cwd);
            return { ...base, systemPrompt: hint === null ? prompt : `${prompt}\n\n${hint}` };
        }
        case "verification":
            return { ...base, systemPrompt: verificationSystemPrompt(cwd) };
        case "fork": {
            const fork = spec.forkBase;
            if (fork === undefined) {
                throw new SubagentError("fork has no parent request to start from");
            }
            return {
                ...base,
                systemPrompt: fork.systemPrompt,
                allowedTools: fork.tools,
                model: fork.model,
                ...(fork.effort !== undefined ? { effort: fork.effort } : {}),
                userPrompt: forkTaskMessage(spec.prompt),
                seedHistory: copyForkHistory(spec.seedHistory ?? []),
            };
        }
        default:
            return { ...base, systemPrompt: generalSystemPrompt(cwd) };
    }
};
