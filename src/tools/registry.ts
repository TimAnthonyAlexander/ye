import { AskUserQuestionTool } from "./askUserQuestion/index.ts";
import { BashTool } from "./bash/index.ts";
import { BashOutputTool } from "./bashOutput/index.ts";
import { DiagnosticsTool } from "./diagnostics/index.ts";
import { EditTool } from "./edit/index.ts";
import { EnterPlanModeTool } from "./enterPlanMode/index.ts";
import { ExitPlanModeTool } from "./exitPlanMode/index.ts";
import { ForgetMemoryTool } from "./forgetMemory/index.ts";
import { GlobTool } from "./glob/index.ts";
import { GrepTool } from "./grep/index.ts";
import { KillAgentTool } from "./killAgent/index.ts";
import { KillMonitorTool } from "./killMonitor/index.ts";
import { KillShellTool } from "./killShell/index.ts";
import { MonitorTool } from "./monitor/index.ts";
import { lspToolsAvailable } from "../lsp/availability.ts";
import { getMcpTool, mcpTools } from "../mcp/manager.ts";
import { DefinitionTool, ReferencesTool, SymbolSearchTool } from "./lspTools/index.ts";
import { ReadTool } from "./read/index.ts";
import { SaveMemoryTool } from "./saveMemory/index.ts";
import { ScheduleWakeupTool } from "./scheduleWakeup/index.ts";
import { SendMessageTool } from "./sendMessage/index.ts";
import { SessionSearchTool } from "./sessionSearch/index.ts";
import { SkillTool } from "./skill/index.ts";
import { SpeakTool } from "./speak/index.ts";
import { SpokenRepliesTool } from "./spokenReplies/index.ts";
import { SpokenRepliesAlwaysTool } from "./spokenRepliesAlways/index.ts";
import { TranscribeTool } from "./transcribe/index.ts";
import { engineFor } from "../voice/catalogue.ts";
import { spokenModeAvailable } from "../voice/spokenMode.ts";
import { TaskOutputTool } from "./taskOutput/index.ts";
import { TaskStopTool } from "./taskStop/index.ts";
import { TaskTool } from "./task/index.ts";
import { TodoWriteTool } from "./todoWrite/index.ts";
import type { Tool } from "./types.ts";
import { WebFetchTool } from "./webFetch/index.ts";
import { WebSearchTool } from "./webSearch/index.ts";
import { WriteTool } from "./write/index.ts";

const LSP_TOOLS: readonly Tool[] = [DefinitionTool, ReferencesTool, SymbolSearchTool];

const TOOLS: readonly Tool[] = [
    ReadTool,
    EditTool,
    WriteTool,
    BashTool,
    BashOutputTool,
    GrepTool,
    GlobTool,
    ...LSP_TOOLS,
    DiagnosticsTool,
    TodoWriteTool,
    ExitPlanModeTool,
    EnterPlanModeTool,
    AskUserQuestionTool,
    TaskTool,
    TaskOutputTool,
    SendMessageTool,
    KillAgentTool,
    MonitorTool,
    KillMonitorTool,
    WebFetchTool,
    WebSearchTool,
    SkillTool,
    SaveMemoryTool,
    ForgetMemoryTool,
    SessionSearchTool,
    KillShellTool,
    ScheduleWakeupTool,
    SpokenRepliesTool,
    SpokenRepliesAlwaysTool,
    TranscribeTool,
    SpeakTool,
];

// Executable but never advertised: reached only through resolveToolAlias, for a
// Claude Code tool name whose call matched nothing Ye could route it to.
const HIDDEN_TOOLS: readonly Tool[] = [TaskStopTool];

const TOOLS_BY_NAME: ReadonlyMap<string, Tool> = new Map(
    [...TOOLS, ...HIDDEN_TOOLS].map((t) => [t.name, t]),
);

const LSP_TOOL_NAMES: ReadonlySet<string> = new Set(LSP_TOOLS.map((t) => t.name));

const TOOLS_WITHOUT_LSP: readonly Tool[] = TOOLS.filter((t) => !LSP_TOOL_NAMES.has(t.name));

export const getTool = (name: string): Tool | undefined =>
    TOOLS_BY_NAME.get(name) ?? getMcpTool(name);

// The navigation tools are only useful with a configured language server; with
// none, they are dropped so the model never spends a turn calling them. MCP
// tools follow the built-ins, in the order their servers connected.
// The spoken-replies tools only while hands-free voice can speak: anywhere else
// they would switch on something that never happens.
const SPOKEN_TOOL_NAMES: ReadonlySet<string> = new Set([
    SpokenRepliesTool.name,
    SpokenRepliesAlwaysTool.name,
]);

// sherpa-onnx ships for macOS and Linux only.
const AUDIO_TOOL_NAMES: ReadonlySet<string> = new Set([TranscribeTool.name, SpeakTool.name]);
const audioToolsAvailable = engineFor() !== null;

export const listTools = (): readonly Tool[] => {
    const withLsp = lspToolsAvailable() ? TOOLS : TOOLS_WITHOUT_LSP;
    const builtins = withLsp.filter(
        (t) =>
            (spokenModeAvailable() || !SPOKEN_TOOL_NAMES.has(t.name)) &&
            (audioToolsAvailable || !AUDIO_TOOL_NAMES.has(t.name)),
    );
    const mcp = mcpTools();
    return mcp.length > 0 ? [...builtins, ...mcp] : builtins;
};

export const unknownToolError = (name: string): string => {
    const names = listTools().map((t) => t.name);
    const ciMatch = names.find((n) => n.toLowerCase() === name.toLowerCase());
    const suggestion = ciMatch && ciMatch !== name ? ` Did you mean "${ciMatch}"?` : "";
    return `unknown tool: ${name}.${suggestion} Available tools: ${names.join(", ")}.`;
};
