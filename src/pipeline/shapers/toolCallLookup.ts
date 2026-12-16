import type { Message, ToolCallRequest } from "../../providers/index.ts";

export const findToolCall = (
    history: readonly Message[],
    id: string,
): ToolCallRequest | undefined => {
    for (let i = history.length - 1; i >= 0; i -= 1) {
        const m = history[i];
        if (!m || m.role !== "assistant" || !m.tool_calls) continue;
        for (const tc of m.tool_calls) {
            if (tc.id === id) return tc;
        }
    }
    return undefined;
};

const MAIN_ARGS = ["path", "file_path", "pattern", "command", "url", "query", "prompt"] as const;

// "Read src/app.tsx" — enough for the model to know what it lost and fetch it
// again, without the result body.
export const describeToolCall = (history: readonly Message[], id: string): string => {
    const call = findToolCall(history, id);
    if (call === undefined) return "tool result";
    let arg = "";
    try {
        const args = JSON.parse(call.function.arguments) as Record<string, unknown>;
        const key = MAIN_ARGS.find((k) => typeof args[k] === "string");
        if (key !== undefined) arg = String(args[key]).replace(/\s+/g, " ").slice(0, 120);
    } catch {
        // Unparseable arguments: the tool name alone still says what was dropped.
    }
    return arg.length > 0 ? `${call.function.name} ${arg}` : call.function.name;
};
