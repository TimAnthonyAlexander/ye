import { Box, Text, useInput, useStdout } from "ink";
import {
    deriveAlwaysRule,
    type PermissionPromptPayload,
    type PromptResponse,
} from "../permissions/index.ts";
import { prettyPath } from "../ui/path.ts";
import { cellWidth } from "../ui/textWidth.ts";
import { theme } from "../ui/theme.ts";
import { columnsOf, rowsOf } from "../ui/tty.ts";
import { KeyHints, Panel, PANEL_CHROME_COLS } from "./panel.tsx";

interface PermissionPromptProps {
    readonly payload: PermissionPromptPayload;
    readonly onRespond: (decision: PromptResponse) => void;
}

export const previewBash = (args: unknown): string => {
    const a = args as { command?: string };
    return a.command ? `$ ${a.command}` : "(unknown command)";
};
export const previewEdit = (args: unknown): string => {
    const a = args as { path?: string; old_string?: string };
    const head = (a.old_string ?? "").replace(/\s+/g, " ").slice(0, 80);
    const path = a.path ? prettyPath(a.path) : "?";
    return `${path}\n  old: ${head}${(a.old_string ?? "").length > 80 ? "…" : ""}`;
};
export const previewWrite = (args: unknown): string => {
    const a = args as { path?: string };
    return a.path ? prettyPath(a.path) : "?";
};
const previewSimple = (args: unknown): string => {
    try {
        return JSON.stringify(args);
    } catch {
        return String(args);
    }
};

export const renderArgs = (name: string, args: unknown): string => {
    switch (name) {
        case "Bash":
            return previewBash(args);
        case "Edit":
            return previewEdit(args);
        case "Write":
            return previewWrite(args);
        default:
            return previewSimple(args);
    }
};

const truncate = (s: string, max = 200): string => (s.length > max ? `${s.slice(0, max)}…` : s);

// Rows the plan prompt needs besides the plan (border, header, path, gaps, the
// y/n line) plus what App draws around it: the tool line above, the status
// bar and the plan usage block below. Generous on purpose, since wrapping is
// estimated: a plan that does not fit loses its tail here, where it says so,
// rather than its header to the frame cap.
const PLAN_CHROME_ROWS = 16;

// The plan's leading lines that fit in `maxRows` terminal rows at `width`,
// with a closing line counting what was left out.
export const fitPlan = (plan: string, width: number, maxRows: number): string => {
    const lines = plan.split("\n");
    const kept: string[] = [];
    let used = 0;
    for (const line of lines) {
        const rows = Math.max(1, Math.ceil(cellWidth(line) / Math.max(1, width)));
        if (used + rows > maxRows - 1) break;
        kept.push(line);
        used += rows;
    }
    if (kept.length === lines.length) return plan;
    return `${kept.join("\n")}\n… ${lines.length - kept.length} more lines`;
};

export const PermissionPrompt = ({ payload, onRespond }: PermissionPromptProps) => {
    const { stdout } = useStdout();
    const always = payload.reason === "tool_use" ? deriveAlwaysRule(payload.toolCall) : null;

    useInput((input, key) => {
        if (key.escape) return onRespond("deny");
        // Ink reports a Ctrl chord as the bare letter, so without this an
        // unrelated chord (Ctrl+A, and Home which arrives as Ctrl+A) would
        // answer the prompt.
        if (key.ctrl || key.meta) return;
        const ch = input.toLowerCase();
        if (ch === "y") return onRespond("allow_once");
        if (ch === "s" && payload.reason !== "exit_plan_mode") return onRespond("allow_session");
        if (ch === "a" && always?.kind === "rule") return onRespond("allow_always");
        if (ch === "n") return onRespond("deny");
    });

    if (payload.reason === "exit_plan_mode") {
        const planText = (payload.toolCall.args as { plan?: string } | null)?.plan ?? "";
        const planDisplay = fitPlan(
            planText,
            columnsOf(stdout) - PANEL_CHROME_COLS,
            Math.max(3, rowsOf(stdout) - PLAN_CHROME_ROWS),
        );
        return (
            <Panel bar={theme.highlight} raised marginBottom={1}>
                <Text bold>Plan ready</Text>
                {payload.planPath && <Text dimColor>saved to {prettyPath(payload.planPath)}</Text>}
                {planDisplay.length > 0 && (
                    <Box marginTop={1}>
                        <Text>{planDisplay}</Text>
                    </Box>
                )}
                <Box marginTop={1}>
                    <KeyHints
                        hints={[
                            ["y", `accept and switch to ${payload.target ?? "NORMAL"}`],
                            ["n", "keep planning"],
                        ]}
                    />
                </Box>
            </Panel>
        );
    }

    if (payload.reason === "enter_plan_mode") {
        const reasonText = (payload.toolCall.args as { reason?: string } | null)?.reason ?? "";
        return (
            <Panel bar={theme.highlight} raised marginBottom={1}>
                <Text bold>Switch to PLAN mode?</Text>
                {reasonText && <Text dimColor>{reasonText}</Text>}
                <Box marginTop={1}>
                    <Text>The agent can only read and search until you accept a plan.</Text>
                </Box>
                <Box marginTop={1}>
                    <KeyHints
                        hints={[
                            ["y", "switch"],
                            ["n", "stay"],
                        ]}
                    />
                </Box>
            </Panel>
        );
    }

    return (
        <Panel bar={theme.warning} raised marginBottom={1}>
            <Text bold>Allow {payload.toolCall.name}?</Text>
            {payload.promptReason && <Text dimColor>flagged: {payload.promptReason.label}</Text>}
            <Box marginTop={1}>
                <Text>{truncate(renderArgs(payload.toolCall.name, payload.toolCall.args))}</Text>
            </Box>
            {always?.kind === "rule" && (
                <Box marginTop={1}>
                    <Text dimColor>
                        always saves <Text bold>{always.text}</Text> to your config
                    </Text>
                </Box>
            )}
            {always?.kind === "none" && (
                <Box marginTop={1}>
                    <Text dimColor>no always-rule: {always.reason}</Text>
                </Box>
            )}
            <Box marginTop={1}>
                <KeyHints
                    hints={[
                        ["y", "allow once"],
                        ["s", "this session"],
                        ...(always?.kind === "rule" ? [["a", "always"] as const] : []),
                        ["n", "deny"],
                    ]}
                />
            </Box>
        </Panel>
    );
};
