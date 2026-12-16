import type { ExploreThoroughness } from "../types.ts";
import { buildExplorePrompt } from "../systemPrompts.ts";

export const EXPLORE_TOOLS: readonly string[] = [
    "Read",
    "Glob",
    "Grep",
    "Definition",
    "References",
    "SymbolSearch",
];

// Guidance, not a cap: the turn ceiling is the same for every kind.
export const thoroughnessHint = (thoroughness: ExploreThoroughness | undefined): string | null => {
    switch (thoroughness) {
        case "quick":
            return "Thoroughness: quick. A few targeted searches, then report.";
        case "very_thorough":
            return "Thoroughness: very thorough. Check every relevant place before you report.";
        default:
            return null;
    }
};

export const exploreSystemPrompt = (cwd: string): string => buildExplorePrompt(cwd, EXPLORE_TOOLS);
