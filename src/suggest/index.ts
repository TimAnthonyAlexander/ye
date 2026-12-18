export { generateSuggestion, type GenerateSuggestionInput } from "./generate.ts";
export {
    countAssistantReplies,
    NO_SUGGESTION,
    reduceSuggestion,
    sanitizeSuggestion,
    shouldGenerateSuggestion,
    visibleSuggestion,
    type SuggestionEvent,
    type SuggestionGate,
    type SuggestionState,
    type SuggestionVisibility,
} from "./suggestion.ts";
