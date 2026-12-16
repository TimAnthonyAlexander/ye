import { Box, Text } from "ink";
import { useMemo, useState } from "react";
import { frameAt, useAnimationTime } from "../ui/clock.ts";
import { colorDepth, theme } from "../ui/theme.ts";
import { shimmerRuns } from "./shimmer.ts";
import { FRAME_MS, FRAMES } from "./spinner.ts";

const VERBS = [
    "Thinking",
    "Pondering",
    "Cogitating",
    "Ruminating",
    "Contemplating",
    "Deliberating",
    "Mulling",
    "Reckoning",
    "Brainstorming",
    "Synthesizing",
    "Distilling",
    "Marinating",
    "Steeping",
    "Brewing",
    "Cooking",
    "Hatching",
    "Conjuring",
    "Divining",
    "Untangling",
    "Wrangling",
    "Noodling",
    "Percolating",
    "Simmering",
    "Sleuthing",
    "Spelunking",
    "Excavating",
    "Investigating",
    "Probing",
    "Musing",
    "Weaving",
    "Crafting",
    "Engineering",
    "Manifesting",
    "Concocting",
    "Plotting",
    "Scheming",
    "Caffeinating",
    "Vibing",
    "Elucidating",
    "Excogitating",
    "Ratiocinating",
    "Confabulating",
    "Galaxy-braining",
    "Hyperfocusing",
    "Yak-shaving",
    "Bikeshedding",
] as const;

const pickVerb = (): string => VERBS[Math.floor(Math.random() * VERBS.length)] ?? "Thinking";

export const Thinking = () => {
    const now = useAnimationTime();
    const [startedAt] = useState(() => Date.now());
    const verb = useMemo(pickVerb, []);
    const elapsed = Math.max(0, now - startedAt);
    const runs = shimmerRuns(`${verb}…`, elapsed, colorDepth, theme);

    return (
        <Box marginBottom={1}>
            <Text color={theme.thinking}>{FRAMES[frameAt(elapsed, FRAME_MS, FRAMES.length)]}</Text>
            <Text> </Text>
            {runs.map((run, i) => (
                <Text key={i} color={run.color} dimColor={run.dim} bold={run.bold}>
                    {run.text}
                </Text>
            ))}
            <Text> </Text>
            <Text dimColor>({Math.floor(elapsed / 1000)}s · thinking)</Text>
        </Box>
    );
};
