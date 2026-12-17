import {
    DEFAULT_STYLE,
    isDefaultStyle,
    loadOutputStyles,
    type OutputStyle,
    resolveOutputStyle,
} from "../outputStyles/index.ts";
import type {
    PickerOption,
    SlashCommand,
    SlashCommandContext,
    SlashCommandResult,
} from "./types.ts";

const SOURCE_LABEL: Readonly<Record<OutputStyle["source"], string>> = {
    builtin: "",
    "claude-user": " (~/.claude)",
    user: " (~/.ye)",
    "claude-project": " (.claude)",
    project: " (.ye)",
};

const apply = async (
    style: OutputStyle | null,
    ctx: SlashCommandContext,
): Promise<SlashCommandResult> => {
    const name = style?.name;
    try {
        await ctx.saveConfigEdits([{ path: "outputStyle", value: name }]);
    } catch (e) {
        return { kind: "error", message: e instanceof Error ? e.message : String(e) };
    }
    ctx.setOutputStyle(name);
    ctx.addSystemMessage(
        `Output style → ${name ?? DEFAULT_STYLE}. Applies from your next message.`,
    );
    return { kind: "ok" };
};

export const OutputStyleCommand: SlashCommand = {
    name: "output-style",
    description:
        "Pick how replies are written: default, Proactive, Concise, Explanatory, Learning, or your own.",
    usage: "/output-style [name]",
    execute: async (args: string, ctx: SlashCommandContext): Promise<SlashCommandResult> => {
        const styles = loadOutputStyles(ctx.projectRoot);
        const arg = args.trim();
        const currentName = ctx.getOutputStyle();
        const current = isDefaultStyle(currentName)
            ? DEFAULT_STYLE
            : (resolveOutputStyle(currentName, styles)?.name ?? DEFAULT_STYLE);

        if (arg.length === 0) {
            const options: PickerOption[] = [
                {
                    id: DEFAULT_STYLE,
                    label: DEFAULT_STYLE,
                    description: "Ye's standard instructions, no style added.",
                },
                ...styles.map((s) => ({
                    id: s.name.toLowerCase(),
                    label: `${s.name}${SOURCE_LABEL[s.source]}`,
                    description: s.description,
                })),
            ];
            const choice = await ctx.pick({
                title: `Output style (currently: ${current})`,
                options,
                initialId: current.toLowerCase(),
            });
            if (choice === null) return { kind: "ok" };
            return apply(resolveOutputStyle(choice, styles), ctx);
        }

        if (isDefaultStyle(arg)) return apply(null, ctx);
        const style = resolveOutputStyle(arg, styles);
        if (style === null) {
            const names = [DEFAULT_STYLE, ...styles.map((s) => s.name)].join(", ");
            return { kind: "error", message: `No output style named "${arg}". Styles: ${names}.` };
        }
        return apply(style, ctx);
    },
};
