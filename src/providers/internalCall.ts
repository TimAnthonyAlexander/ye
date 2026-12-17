import type { Config } from "../config/index.ts";
import { smallModelFor } from "./smallModel.ts";
import type { Provider } from "./types.ts";

// Model calls the user never reads as a turn. Compaction summaries stay on the
// active model, whose summary the rest of the session is built on; the others
// are short and mechanical, so they run on the provider's small model.
export type InternalCallKind = "summarize" | "memory" | "webFetch" | "goal";

export interface InternalCallTarget {
    readonly provider: Provider;
    readonly model: string;
    readonly providerOptions: Readonly<Record<string, unknown>>;
}

export interface ResolveInternalCallInput {
    readonly config: Config;
    readonly kind: InternalCallKind;
    readonly activeProvider: Provider;
    readonly activeModel: string;
    readonly activeProviderOptions?: Readonly<Record<string, unknown>>;
}

// Thinking tokens are pure waste on these calls. Each adapter maps the flag to
// the cheapest setting its model accepts — OpenRouter checks the per-model
// `canDisable` policy, Anthropic picks disabled / between_tools / effort low
// per model, OpenAI drops to effort low, and Ollama leaves thinking off unless
// asked.
const SMALL_PROVIDER_OPTIONS: Readonly<Record<string, unknown>> = { reasoning: false };

// Precedence: webTools.summarizeModel (WebFetch only) → the provider's small
// model → the active model, when the provider has no small model.
export const resolveInternalCall = (input: ResolveInternalCallInput): InternalCallTarget => {
    const active: InternalCallTarget = {
        provider: input.activeProvider,
        model: input.activeModel,
        providerOptions: input.activeProviderOptions ?? {},
    };
    if (input.kind === "summarize") return active;

    if (input.kind === "webFetch") {
        const explicit = input.config.webTools?.summarizeModel;
        if (explicit && explicit.length > 0) return { ...active, model: explicit };
    }

    const small = smallModelFor(input.activeProvider.id, input.activeModel);
    if (small === null) return active;
    return {
        provider: input.activeProvider,
        model: small,
        providerOptions: SMALL_PROVIDER_OPTIONS,
    };
};
