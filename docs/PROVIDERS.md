# Ye — Providers

Ye talks to LLMs through a single `Provider` interface. **Shipped:** OpenRouter, Anthropic-direct (with prompt caching), OpenAI (via Responses API), DeepSeek (native, with reasoning round-trip), Ollama (local — `http://localhost:11434`, no API key required for local models), llama.cpp's `llama-server` (local or remote, optional key), and Anthropic (Subscription) / ChatGPT (Subscription) through the local dario proxy — eight in all. Adding a ninth provider is a single new folder under `src/providers/` and a registry entry — no other code changes. **Web tools (WebFetch/WebSearch) shipped early** — originally Phase 6, pulled forward.

## The interface

```ts
interface Provider {
  id: string;                              // "openrouter" | "anthropic" | "openai" | "deepseek" | "ollama" | "llama" | "dario" | "dario-openai"
  stream(input: ProviderInput): AsyncIterable<ProviderEvent>;
  countTokens?(messages: Message[]): Promise<number>;
  getContextSize(model: string): Promise<number>;   // tokens; falls back to 128_000 on failure
  capabilities: ProviderCapabilities;
}

interface ProviderInput {
  model: string;                           // e.g. "deepseek/deepseek-v4-pro"
  messages: Message[];                     // Ye's canonical shape
  tools: ToolDefinition[];                 // Ye's canonical shape
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  providerOptions?: Record<string, unknown>; // e.g. OpenRouter's provider.order
}

type ProviderEvent =
  | { type: "text.delta"; text: string }
  | { type: "reasoning.delta"; text: string }
  | { type: "reasoning.complete"; details: readonly ReasoningDetail[] }
  | { type: "citations"; citations: readonly Citation[] }
  | { type: "tool_call.starting"; id: string; name: string }
  | { type: "tool_call"; id: string; name: string; args: unknown }
  | { type: "usage"; usage: ProviderUsage }
  | { type: "model.fallback"; from: string; to: string; reason?: "refusal" | "pool" }
  | { type: "stop"; reason: StopReason; error?: ProviderError };

interface ProviderCapabilities {
  promptCache: boolean;                    // true everywhere except Ollama
  toolUse: boolean;
  vision: boolean;                         // adapter sends Message.images
  serverSideWebSearch: boolean;            // built-in web_search (Anthropic, OpenRouter)
}
```

`Message` is Ye's own canonical shape, not vendor-specific. Each provider implements two adapters:

- **Outbound:** Ye `Message[]` + `ToolDefinition[]` → vendor request body.
- **Inbound:** vendor stream chunks → Ye `ProviderEvent`s.

**Tool-call format normalization happens in the provider, not in the pipeline.** This is the firewall against vendor drift.

## Context-window discovery

`getContextSize(model)` returns the model's max context window in tokens. Used by the pipeline's auto-compact shaper to compute the trigger threshold (`currentTokens / contextWindow >= config.compact.threshold`).

- **OpenRouter:** `GET https://openrouter.ai/api/v1/models` exposes `context_length` per model.
- **Anthropic:** hardcoded per-model lookup table (vendor doesn't expose a discovery endpoint). Lives in `src/providers/anthropic/models.ts`. Current values: 1M for opus 4.6/4.7 and sonnet 4.6 (the API exposes the 1M window on the same model ID; no beta header required as of 2026-03-13); 200K for haiku 4.5 (no 1M variant).
- **OpenAI:** hardcoded per-model lookup table. Lives in `src/providers/openai/models.ts`.
- **DeepSeek:** hardcoded per-model lookup table. Lives in `src/providers/deepseek/models.ts`. V4 Pro / V4 Flash both at 1M; the legacy `deepseek-chat` / `deepseek-reasoner` aliases (deprecating 2026-07-24) are also listed.
- **Ollama:** `POST /api/show` per model. Reads Modelfile `num_ctx` first (Modelfile-author override), then scans `model_info` for any `*.context_length` field (architecture-scoped — `llama.context_length`, `qwen3.context_length`, etc.). Cached in-memory per session. Lives in `src/providers/ollama/models.ts`.
- **Fallback on any failure:** `128_000`. Logged but not surfaced to the user.

The pipeline calls `getContextSize` **once per session**, on first turn, and caches the result in `SessionState.contextWindow`. No per-turn refetch. **A `/provider` or `/model` switch refetches and updates the cache** — different providers report different windows for the same model, and Anthropic's table is per-model.

## Errors

`stream()`'s terminal `stop` event carries a structured `ProviderError` instead
of a free-form string. Defined in `src/providers/types.ts`:

```ts
type ProviderErrorKind =
  | "rate_limit"        // 429
  | "overloaded"        // Anthropic 529 / OpenRouter "overloaded"
  | "server"            // 5xx
  | "auth"              // 401 / 403
  | "bad_request"       // 400 — generic
  | "max_tokens_invalid" // 400 — max_tokens parameter rejected
  | "prompt_too_long"   // 400 — prompt exceeds context window
  | "refusal"           // model safety classifier declined (Anthropic stop_reason "refusal")
  | "thinking_invalid"  // 400 — a thinking block sent back no longer matches its conversation
  | "network"           // fetch-level (DNS, TLS, connection refused)
  | "stream_error"      // mid-stream parse/disconnect
  | "unknown";

interface ProviderError {
  readonly kind: ProviderErrorKind;
  readonly message: string;
  readonly retryable: boolean;
  readonly status?: number;
}
```

Helpers live in `src/providers/errors.ts`: `classifyHttpError({status, body, fallbackMessage})`,
`networkError(msg)`, `streamError(msg)`, `classifyMidStreamError(msg)` (sniffs
mid-stream `error` chunks for known kinds), and `isRetryable(err)`.

The recovery layer in `src/pipeline/recovery.ts` consumes these — see
PIPELINE.md "Recovery (Phase 4 — shipped)". Branching on `err.kind` outside
the providers/recovery modules is fine; branching on `provider.id` is still
forbidden.

## Non-streaming fallback

`ProviderInput.stream` is an optional flag. Default `true`. When `false`, the
provider POSTs without `stream: true` in the body and synthesises ProviderEvents
from the single non-streamed JSON via `parseBatch()`. Both providers expose
this. The recovery layer flips this on the first stream_error retry — the
transport switch is treated as a free retry (no attempt-counter bump).

## Capabilities flag

The pipeline asks `provider.capabilities` before deciding to:
- set up prompt-cache markers (Anthropic),
- attach image content blocks (vision),
- expect structured tool-use blocks vs OpenAI-style `tool_calls` arrays.

New capabilities are added as boolean flags rather than `if (provider.id === ...)` branches. Branches on `provider.id` are forbidden outside the provider module itself.

## OpenRouter (Phase 1)

- POST `https://openrouter.ai/api/v1/chat/completions`
- Auth: `Authorization: Bearer ${env[config.providers.openrouter.apiKeyEnv]}`
- Streaming: SSE, `data: {json}` lines, `[DONE]` terminator.
- `provider.order` + `allow_fallbacks: false` from `defaultModel.providerOrder` / `defaultModel.allowFallbacks` in config.
- Tool-call format: OpenAI-compatible `tool_calls` array on assistant deltas.
- `capabilities.promptCache = true`.
- **Routing strategy:** `defaultModel.routing` (`cheapest` | `fastest` | `latency` | `sticky`, default `cheapest`) maps to OpenRouter's `provider.sort` (`price` | `throughput` | `latency`). The `sticky` strategy captures the upstream from the SSE chunk's top-level `provider` field on the first turn for a given model and pins subsequent turns to it via `provider.order`. Pins live in `SessionState.pinnedUpstream` (per-model record); `/model` and `/provider` switches clear them. User-facing toggle: `/routing`. Explicit `defaultModel.providerOrder` overrides routing entirely.
- **Upstream provider tracking:** the SSE parser captures the top-level `provider` field from chunks and emits it on the usage event as `ProviderUsage.upstream`. Used by sticky routing to identify which upstream served the request.

## Anthropic (Phase 3 — shipped)

- POST `https://api.anthropic.com/v1/messages`
- Auth: `x-api-key` header. `anthropic-version: 2023-06-01` (additive features, not a version bump).
- Native tool-use blocks. Distinct top-level `system` parameter (not a `system` message). Tools use `input_schema` (not `parameters`).
- Streaming: SSE with `event:` + `data:` framing. The shared `sseDataLines` iterator skips the `event:` line; the `data:` payload's `type` field is sufficient to dispatch.
- Stream events: `message_start` → `content_block_start` (text or tool_use) → `content_block_delta` (`text_delta` / `input_json_delta` / thinking deltas — thinking blocks and their signatures are parsed and replayed on the next request) → `content_block_stop` → `message_delta` (carries `stop_reason`) → `message_stop`. Errors arrive as `event: error` mid-stream.
- Tool-use blocks accumulate `input_json_delta` chunks per content-block index and are emitted as `tool_call` events once `stop_reason: tool_use` is seen.
- **Prompt caching:** `capabilities.promptCache = true`. The adapter places `cache_control: { type: "ephemeral" }` markers on the last system block, the last tool definition, and the newest non-empty block of the last message.
- **Sampling params (handled in `adapt.ts`):** `temperature` is rejected — a 400, not a silent ignore — from Opus 4.7 onward and across the whole 5 family, so `rejectsSampling()` drops it for `claude-opus-4-7*`, `claude-opus-4-8*`, `claude-opus-5*`, `claude-sonnet-5*` and `claude-fable-5*`. The 4.6 line still accepts it. `top_p`/`top_k` are not currently emitted by Ye.
- **Message conversion:** Ye's canonical OpenAI-style messages → Anthropic shape. Adjacent `tool` results merge into a single `user` message with multiple `tool_result` blocks (Anthropic's required shape). Assistant turns with tool calls become content arrays of `[text?, tool_use, ...]`. `system` messages are pulled out and concatenated into the top-level `system` field.

## OpenAI (Phase 3 — shipped)

- POST `https://api.openai.com/v1/responses`
- Auth: `Authorization: Bearer ...` (OPENAI_API_KEY)
- **Responses API v1:** Uses explicit item types (`message`, `function_call`, `function_call_output`, `reasoning`). No server-side session stickiness in Ye (uses `store: false` + `previous_response_id` emulation via replaying items in `input`).
- **Strict Schema:** Recursive schema transformation in `adapt.ts` ensures `additionalProperties: false` and `required` arrays include every property at every level to satisfy OpenAI's pedantic validator.
- **Prompt caching:** `capabilities.promptCache = true` (automatic 90% discount on GPT-5 family).
- **Reasoning:** `reasoning.delta` events emitted for thought summaries. `reasoning.effort` configurable via `providerOptions.reasoningEffort`.
- **Tool calls:** Reconstructed from `response.output_item.added` + semantic argument deltas. Map `call_id` to Assistant tool calls and use `fc_` item prefixes in multi-turn history.

## DeepSeek (native, shipped)

- POST `https://api.deepseek.com/chat/completions`
- Auth: `Authorization: Bearer ${env[config.providers.deepseek.apiKeyEnv]}` (default env var: `DEEPSEEK_API_KEY`)
- **OpenAI-compatible chat completions shape** — no Responses API. Body fields: `model`, `messages`, `stream`, `tools`, `thinking: { type: "enabled" | "disabled" }`, `reasoning_effort: "high" | "max"`, `stream_options: { include_usage: true }`.
- **Streaming:** standard SSE, `data: {json}` lines, `[DONE]` terminator. Reasoning streams first (`delta.reasoning_content`) then content (`delta.content`) — the two never appear in the same chunk. Usage arrives in a final chunk with empty `choices` when `stream_options.include_usage: true`.
- **Reasoning round-trip rules (the reason this provider exists):**
  - **Inside a tool-call sub-loop within one user turn:** `reasoning_content` MUST be sent back on every assistant message (else HTTP 400). The adapter walks messages and includes it on every assistant message *at or after* the last user message.
  - **Between user turns:** `reasoning_content` is stripped from every assistant message *before* the last user message — per DeepSeek's official guidance ("the API ignores it; concatenating long CoTs from earlier turns tends to degrade subsequent response quality").
  - Implemented in `deepseek/adapt.ts:toWireMessages`. Source-of-truth on Ye's side is still `Message.reasoning_details` (the canonical structured form); the adapter flattens the `reasoning.text` blocks into a single `reasoning_content` string at wire time.
- **Thinking effort:** `reasoning_effort` clamps to `"high"` or `"max"`. DeepSeek remaps `low`/`medium` → `high` and `xhigh` → `max` upstream; Ye's adapter mirrors this so the `effort` hint passed via `providerOptions.reasoning` works regardless of which value the user picked. `reasoning: false` (explicit opt-out) → `thinking: { type: "disabled" }`.
- **Capabilities:** `promptCache: true` (automatic prefix caching, no markers needed), `toolUse: true`, `vision: false`, `serverSideWebSearch: false`.
- **Stop reason mapping:** `stop` → `end_turn`, `tool_calls` → `tool_use`, `length` → `max_tokens`, `content_filter` / `insufficient_system_resource` → `error`.
- **Anthropic-format passthrough not used:** DeepSeek also exposes an Anthropic-compatible base URL at `https://api.deepseek.com/anthropic`. Ye uses the OpenAI shape only — simpler and matches Ye's canonical message format.

## Ollama (shipped)

- POST `${baseUrl}/api/chat` (default `baseUrl` = `http://localhost:11434`)
- Auth: **no key required for local servers.** `tryBuildProvider()` does NOT raise `MissingKeyError` for Ollama — local Ollama is keyless by design. When `OLLAMA_API_KEY` is set (cloud / remote routes), it's sent as `Authorization: Bearer ...`.
- **NDJSON streaming, not SSE.** Each chunk is one complete JSON object on its own line; the stream terminates on a chunk with `"done": true` (which carries `prompt_eval_count`, `eval_count`, and timing stats). The shared `sse.ts` iterator does not apply here — Ollama gets its own `ndjson.ts` line iterator.
- **Tool-call wire format differs from OpenAI's:** `function.arguments` arrives as an already-parsed JSON object, not a string. The adapter `JSON.parse`s our canonical string form when serializing assistant turns, and `JSON.stringify`s on the way back is unnecessary. Tool replies use `{ role: "tool", tool_name, content }` (note: `tool_name`, NOT `tool_call_id`) — matching is positional, so synthesized `id`s on the inbound side are kept private to Ye.
- **Reasoning ("thinking") is opt-in.** When `providerOptions.think === true`, the request sets `think: true` and the stream emits `message.thinking` chunks → `reasoning.delta` events. Default is off so non-thinking models don't 400.
- **Stop reason inference:** Ollama's `done_reason` is `stop` even when tool calls were emitted. The stream parser overrides to `tool_use` when any tool calls accumulated during the stream.
- **Capabilities:** `promptCache: false`, `toolUse: true`, `vision: false`, `serverSideWebSearch: false`.
- **Provider options:** `think` (boolean, default false), `numCtx` (override `options.num_ctx`), `keepAlive` (string or number — passed verbatim), `format` (string `"json"` or a JSON Schema object).
- **Model picker is dynamic.** Unlike the other providers, the registered static list is just three popular tool-capable defaults (`qwen4:35b-a3b`, `qwen3.8:27b`, `gpt-oss:20b`). When `/model` opens with the active provider as `ollama`, it calls `GET /api/tags` and lists locally pulled models under "installed locally", with the static defaults under "popular (pull to use)". Transport failure (server not running) surfaces a friendly message and falls back to the defaults.

## llama-server (shipped)

Provider id `llama`, labelled "llama-server" in `/provider`. llama.cpp's own HTTP server, not Ollama: it has no `/api/*` routes, so the Ollama provider cannot talk to it.

- POST `${baseUrl}/v1/responses` (default `baseUrl` = `http://localhost:8080`, llama-server's default port). `baseUrl` is the server root; a typed `/v1` is stripped (`normalizeLlamaUrl`).
- A thin builder (`providers/llama/index.ts`) over `createOpenAIProvider`, like `dario-openai`. Differences, each a parameter: `toLlamaBody` keeps only `model input instructions stream max_output_tokens temperature tools tool_choice parallel_tool_calls`; tool schemas go non-strict (`strictTools: false`), because llama.cpp turns the schema into a grammar and strict mode marks every property required, forcing the model to fill optional arguments; system text in `instructions`.
- **Thinking off for internal calls.** A call with `reasoning: false` (summaries, memory selection) gets `chat_template_kwargs: {enable_thinking: false}`. Thinking models (Qwen) otherwise spend most of a short call thinking.
- **Auth optional.** `apiKey` on `OpenAIDeps` is now optional; without one no `Authorization` header is sent. `LLAMA_API_KEY` or `providers.llama.apiKey`, sent as `Bearer`.
- **Context size from the server.** `GET /v1/models` lists each model's `meta.n_ctx` (the per-slot context, not `n_ctx_train`). Asked once per provider instance; a server with one model answers any id with it (`findLlamaModel`). Unreachable or a refused key → the 128k fallback.
- **Slow start.** llama-server sends nothing until it has read the whole prompt (~70 tokens/s on ee12's GPU: an 11k-token prompt is 2.5 minutes of silence), so the provider declares `slowStartMs` (10 minutes), which `dispatch.ts` adds to the stall timeout for the first event only.
- **Stream differences** handled in the shared `openai/stream.ts`: thinking arrives as `response.reasoning_text.delta` (now a `reasoning.delta` like the summary deltas), and a function call is closed by `response.output_item.done` alone, never by `function_call_arguments.done`; the parser now emits a call from whichever comes first, once. Reasoning items carry an empty `encrypted_content`, so nothing is kept for replay.
- **Context overflow** is a 400 `exceeds the available context size`, classified `prompt_too_long`.
- `/model` lists the server's `/v1/models`, labelled by file name without `.gguf`. Before the server has been asked (a `--provider llama` run) the model id is the placeholder `llama-server`. Absent from `pricing.ts`; no session titles (`titleModelFor` returns null).
- Setup is commands, not config editing (`commands/llama.ts`): `/provider llama url <url>`, `/provider llama key` (masked prompt, so the key never reaches `history.jsonl`; a key typed after `key` is refused), `/provider llama key clear`, `/provider llama status`. `/provider llama` probes the server first and refuses the switch with the fixing command when it does not answer or refuses the key. Plain `http://` to another host with a key gets a warning in `status`, the switch message and `/doctor`.

## Anthropic (Subscription) via dario (shipped)

Provider id `dario`, labelled "Anthropic (Subscription)" in `/provider`.

- POST `${baseUrl}/v1/messages` (default `baseUrl` = `http://localhost:3456`).
- [dario](https://github.com/askalf/dario) is an unofficial, third-party local proxy. Its client-facing surface is the **standard Anthropic Messages API**; it re-auths each request with the subscriber's own Pro/Max OAuth token and rebuilds it into Claude Code's wire shape before forwarding to `api.anthropic.com`. So this is not a new protocol — `adapt.ts` and `stream.ts` are shared with the `anthropic` provider verbatim, and `src/providers/dario/wire.test.ts` pins that against a `Bun.serve` stand-in.
- `createAnthropicProvider` takes optional `id`, `contextSizes`, `capabilities`, `headers` and `responseEvents`; omitting them reproduces `api.anthropic.com` exactly, which is what `buildAnthropicFromConfig` still does.
- Auth: **no key required**, like Ollama. `resolveApiKey` falls back to the placeholder `"dario"` — the proxy ignores the client key unless the operator set `DARIO_API_KEY` on the daemon, in which case the same value is sent. `DARIO_API_KEY` is deliberately distinct from `ANTHROPIC_API_KEY`, which stays with the per-token provider.
- **Capabilities:** `promptCache: true`, `toolUse: true`, `vision: true`, `serverSideWebSearch: false`. The OAuth path carries no `web_search` server tool, so `WebSearch` falls through to Ye's own Brave/DuckDuckGo engines.
- **Model namespace is dario's, not the raw API's.** A trailing `[1m]` is a client-side label: the proxy strips it and rides the `context-1m-2025-08-07` beta instead, because the literal `X[1m]` id 404s upstream. Plain ids are therefore 200K and `[1m]` ids are 1M. Every family except haiku has a `[1m]` variant — real Claude Code never offers a 1M haiku. The static list is the fallback: `/model` lists what dario's `GET /v1/models` advertises (its `anthropic`-owned `claude-` ids, aliases skipped), and `darioContextSize` sizes a discovered id by the same rule.
- **Headers both ways.** Every request carries `x-dario-consumer: ye` (dario-local attribution; not a CC identity header, so the passthrough never forwards it upstream). A response with `x-dario-pool-fallback: <model>` — another model served because the asked one's seats were drained — yields a `model.fallback` event with `reason: "pool"` and the `↻ dario pool drained · dario/<model> answered instead` notice.
- **Two marker system blocks buy Ye's own tools back.** dario's default path replaces the request with Claude Code's — CC's ~25KB system prompt and CC's canonical tool definitions, with anything CC lacks (Task, TodoWrite, BashOutput, Kill*, Diagnostics, SaveMemory, the LSP tools) round-robined onto a fallback slot and never advertised. Its `isGenuineCCClient()` passthrough forwards `system` and `tools` byte-faithfully instead, and the discriminator is structural: `system` an array of 2+ blocks, block 0 containing `x-anthropic-billing-header:`, block 1 opening with a CC system-prompt opener or naming the Claude Agent SDK. `providers/dario/passthrough.ts` prepends exactly those two blocks (dario overwrites block 0 with its own billing tag) and sends an empty `user-agent`, because that header is forwarded verbatim on this path and Bun's default is not what a CC request looks like. `anthropic/adapt.ts` emits one system block per system message so the shape is expressible at all. Measured on dario 5.5.32: without the markers the model answers `Read{file_path}`; with them, `Read{path}`. Both classify `five_hour` at `GET /analytics`. On that path dario strips every client `cache_control` (system, messages, tools) and stamps its own breakpoints where Claude Code puts them; since 5.5.80 it also skips its orchestration-tag scrub for such requests, so the `<system-reminder>` → `<system-note>` rename in `reminders.ts` is now a safety net for older proxies, not a necessity.
- **Absent from `pricing.ts` on purpose.** `lookupPricing` returns `undefined` for any id it does not name, so subscription turns record null cost. Adding them to `ANTHROPIC_PRICING` would invent per-token dollars for a flat-fee plan and corrupt lifetime totals.
- **Setup lives in `src/dario/`, not here.** Selecting the provider offers, with explicit consent at each step, to install dario, upgrade one older than 6.23.5 (through brew or npm, whichever owns the resolved binary), start the proxy detached, and run `dario login` with the terminal handed over. See YE.md for the flow; nothing there is implicit and only a declined install aborts the switch. `/status`, `/usage` and the status bar show dario's own `GET /usage` seat readings (5h/7d used, resets, weekly pace) as dario's.

## ChatGPT (Subscription) via dario (shipped)

Provider id `dario-openai`, labelled "ChatGPT (Subscription)" in `/provider`.

- POST `${baseUrl}/v1/responses` (default `baseUrl` = `http://localhost:3456`, the same proxy root as `dario`; the builder appends `/v1`). dario forwards that body as written to `chatgpt.com/backend-api/codex` on the stored ChatGPT seat and streams the backend's SSE back untouched.
- A thin builder (`providers/dario/chatgpt.ts`) over `createOpenAIProvider`, which now takes optional `id`, `label`, `contextSize`, `capabilities`, `headers`, `build`, `shapeBody`, `alwaysStream` and `responseEvents`; omitting them reproduces `api.openai.com`.
- **Body allowlist.** The Codex backend 400s on anything outside `model input stream store instructions tools tool_choice parallel_tool_calls reasoning include prompt_cache_key text`, and dario does not scrub the verbatim route, so `toCodexBody` keeps exactly those. `max_output_tokens`, `temperature`, `prompt_cache_retention` and `prompt_cache_options` never leave Ye on this provider.
- **Always streams.** Non-streaming is a 400 there; `alwaysStream` makes the recovery layer's batch fallback a streamed retry.
- **`instructions`, not a developer message,** on every model, matching what the Codex CLI and dario's translators send this backend. `store:false` and encrypted-reasoning `include` pass through.
- Keyless (placeholder `dario`, `DARIO_API_KEY` when the proxy is keyed), context sizes from `OPENAI_CONTEXT_SIZES`, absent from `pricing.ts`, `serverSideWebSearch: false` (dario's ChatGPT web search exists only for Messages requests declaring `web_search_20260209`).
- Models: `/model` lists the seat's `openai`-owned ids from `GET /v1/models`, falling back to a static `gpt-5.6-sol/terra/luna` + `gpt-5.5` list. The session-title pick is the smallest Luna the seat lists, else no title.
- Setup shares `ensureDarioReady` with `plan: "chatgpt"`: no Claude login is ever asked for; readiness is `GET /codex`; no seat → `dario add altman` with the terminal handed over; a proxy Ye starts for a user with no Claude login gets `--no-claude-auth`.

## System prompt variant for local models

Local Ollama models (typically 7B–30B params) have weaker instruction-following and tighter context budgets than frontier hosted models. The full system prompt (~11k tokens — skills/hooks blocks, deep tool docs, tone philosophy) overwhelms them.

`buildSystemPrompt(env)` in `src/pipeline/systemPrompt.ts` dispatches on `env.providerId` and `env.model`:
- `"ollama"`, a context window under 64k (`SMALL_CONTEXT_WINDOW`, from `state.contextWindow`), or any model whose id has a `mini` / `nano` segment (`isSmallModel()` in `providers/modelTier.ts`, e.g. `gpt-5.4-mini`) → `buildSmallSystemPrompt(env)` (~1.9k tokens, ~5.8× smaller). Drops the skills/hooks blocks and the verbose tool-docs prose; keeps the PLAN-mode template intact, output-format rules, permission semantics, and one-line tool schemas with key constraints.
- anything else → the full prompt.

`providerId` is threaded through `assemble({ state, model, providerId })` and forwarded by every caller (`turn.ts`, `recovery.ts`, `shapers/index.ts`). Adding another local provider with the same characteristics is a one-line change in the dispatcher.

## Selection

`getProvider(config, id)` returns the implementation; `id` defaults to `config.defaultProvider`. The boot path uses the `defaultModel.provider` + `defaultModel.model` pair from config. **Mid-session switching** is wired through `/provider` and `/model` slash commands — App rebuilds the provider, refetches `getContextSize`, and writes `state.activeModel` so the pipeline picks up the new model on the next turn. Per-subagent provider override is still a Phase 5 concern.

### Model registry

`src/providers/models.ts` is the single source of truth for the user-facing model picker. Each entry is `{ provider, id, label }` — `id` is the provider-native model name passed to the API; `label` is what `/model` shows in the picker and the status bar. **No other file enumerates models.**

Current entries (full list lives in `src/providers/models.ts`):

| Provider | id | Label |
|---|---|---|
| openrouter | `~google/gemini-flash-latest` | Gemini Flash (latest) |
| openrouter | `google/gemini-4-carbon`, `google/gemini-4-hydrogen`, `google/gemini-3.5-flash-lite` | Gemini 4 Carbon / 4 Hydrogen / 3.5 Flash Lite |
| openrouter | `moonshotai/kimi-k3.1-pro`, `z-ai/glm-5.4`, `qwen/qwen4-max` | Kimi K3.1 Pro / GLM 5.4 / Qwen4 Max |
| openrouter | `deepseek/deepseek-v4-pro` | DeepSeek v4 Pro (OpenRouter) |
| openrouter | `anthropic/claude-opus-5.5`, `anthropic/claude-sonnet-5.5`, `anthropic/claude-haiku-5.5` | Opus / Sonnet / Haiku 5.5 (OpenRouter) |
| openrouter | `anthropic/claude-fable-5.2`, `anthropic/claude-fable-5.1` | Fable 5.2 / 5.1 (OpenRouter) |
| openrouter | `anthropic/claude-opus-5`, `anthropic/claude-sonnet-5`, `anthropic/claude-fable-5` | Opus / Sonnet / Fable 5 (OpenRouter) |
| openrouter | `anthropic/claude-opus-4.8`, `anthropic/claude-opus-4.7`, `anthropic/claude-sonnet-4.6`, `anthropic/claude-haiku-4.5` | Opus 4.8 / 4.7, Sonnet 4.6, Haiku 4.5 (OpenRouter) |
| openrouter | `google/gemini-3.1-pro-preview`, `google/gemini-2.5-flash-lite` | Gemini 3.1 Pro Preview / 2.5 Flash Lite |
| deepseek | `deepseek-v4-pro` | DeepSeek V4 Pro |
| deepseek | `deepseek-flash` | DeepSeek Flash |
| anthropic | `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5` | Opus / Sonnet / Haiku 5.5 |
| anthropic | `claude-fable-5-2`, `claude-fable-5-1` | Fable 5.2 / 5.1 |
| anthropic | `claude-opus-5`, `claude-sonnet-5`, `claude-fable-5` | Opus / Sonnet / Fable 5 |
| anthropic | `claude-opus-4-8`, `claude-opus-4-7`, `claude-sonnet-4-6`, `claude-haiku-4-5` | Opus 4.8 / 4.7, Sonnet 4.6, Haiku 4.5 |
| dario | `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-fable-5-2`, `claude-fable-5-1`, `claude-opus-5`, `claude-sonnet-5`, `claude-fable-5`, `claude-opus-4-8` (each also as `…[1m]`) | … (Subscription) — fallback for dario's live `/v1/models` |
| dario | `claude-haiku-5-5`, `claude-haiku-4-5` | Haiku (Subscription) |
| openai | `gpt-6.2-sol`, `gpt-6.3-astra`, `gpt-6.2-astra`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-luna` | GPT-6.x family |
| openai | `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna` | GPT-5.6 Sol / Terra / Luna |
| openai | `gpt-5.5-pro`, `gpt-5.5`, `gpt-5.4`, `gpt-5.4-mini`, `gpt-5.2-pro`, `gpt-5.2` | GPT-5.5 / 5.4 / 5.2 |
| openai | `gpt-5.3-codex`, `gpt-5.1`, `gpt-4.1` | Deprecated but still served |
| dario-openai | `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-5.5` | … (Subscription) — fallback for the seat's discovered list |
| ollama | `qwen4:35b-a3b`, `qwen3.8:27b`, `gpt-oss:20b` | Tool-capable local defaults — actual list comes from `/api/tags` |

The first OpenRouter entry (`~google/gemini-flash-latest`) is also the configured `defaultModel`. `defaultModelFor(providerId)` returns the first entry for a provider — used by `/provider` to pick a sensible model when switching providers (don't carry a model across providers). For Ollama, the static entries are placeholders so `defaultModelFor("ollama")` returns something usable post-switch; the live `/api/tags` listing in `/model` shows what's actually pulled.

### Config: missing-provider auto-merge

`loader.ts` merges any provider entry present in `DEFAULT_CONFIG.providers` but missing from the user's on-disk config — at load time, in-memory only. The user's saved file is **not** rewritten. This means existing configs created before Anthropic existed automatically gain the Anthropic provider config without forcing a manual edit. Users who customize an existing entry keep their version verbatim.

## Files

```
src/providers/
├── index.ts            # registry: getProvider(), PROVIDER_IDS, isMissingKeyError, re-exports model registry
├── build.ts            # tryBuildProvider() — handles missing-key prompts and config persistence
├── apiKey.ts           # resolveApiKey / setProviderApiKey — split from build.ts so a provider
│                       # module can resolve its key without importing the registry cycle
├── models.ts           # cross-provider model registry (id, label) + defaultModelFor()
├── pricing.ts          # per-call USD cost estimation; consumed by status bar + usage.jsonl
├── errors.ts           # ProviderError taxonomy + classifyHttpError / isRetryable helpers
├── types.ts            # Provider, ProviderInput, ProviderEvent, Message, ToolDefinition, ProviderCapabilities
├── sse.ts              # generic SSE line-iteration helper (reused by all providers)
├── openrouter/
│   ├── index.ts        # Provider impl
│   ├── adapt.ts        # Ye Message[] + Tools → OpenAI-compatible body
│   └── stream.ts       # SSE chunk → ProviderEvent
├── anthropic/          # Phase 3 — shipped
│   ├── index.ts        # Provider impl, MissingAnthropicKeyError
│   ├── adapt.ts        # Ye Message[] → Anthropic body (system split, tool_use/tool_result blocks, cache marker)
│   ├── stream.ts       # event: + data: SSE → ProviderEvent
│   └── models.ts       # per-model context-size table + rejectsSampling() guard
├── dario/              # Anthropic (Subscription) + ChatGPT (Subscription) — shipped
│   ├── index.ts        # thin builder over createAnthropicProvider (no MissingKeyError — keyless)
│   ├── chatgpt.ts      # dario-openai: thin builder over createOpenAIProvider + Codex body allowlist
│   ├── passthrough.ts  # marker system blocks + blank user-agent → dario forwards Ye's own tools
│   ├── reminders.ts    # <system-reminder> → <system-note>, safety net for pre-5.5.80 proxies
│   ├── poolFallback.ts # x-dario-pool-fallback → model.fallback (reason "pool")
│   ├── discovery.ts    # GET /v1/models, split by owner into the two plans
│   └── models.ts       # dario's namespace: plain ids 200K, generated [1m] ids 1M
├── openai/             # Phase 3 — shipped
│   ├── index.ts        # Provider impl, MissingOpenAIKeyError
│   ├── adapt.ts        # Ye Message[] → Responses API body (recursive strict schema, instruction split)
│   ├── stream.ts       # semantic event SSE -> ProviderEvent (reasoning deltas, function_call item support)
│   └── models.ts       # per-model context-size table
├── deepseek/           # native, shipped
│   ├── index.ts        # Provider impl, MissingDeepSeekKeyError
│   ├── adapt.ts        # Ye Message[] → DeepSeek body; tool-loop window strip rule on reasoning_content
│   ├── stream.ts       # SSE chunk → ProviderEvent; reasoning_content + content phases
│   └── models.ts       # per-model context-size table (V4 Pro/Flash both 1M)
└── ollama/             # shipped
    ├── index.ts        # Provider impl + buildOllamaFromConfig (no MissingKeyError — local is keyless)
    ├── adapt.ts        # Ye Message[] → /api/chat body (parsed-object tool args, tool_name on replies)
    ├── stream.ts       # NDJSON parser → ProviderEvent (text, thinking, accumulated tool_calls, done_reason override)
    ├── ndjson.ts       # newline-delimited JSON line iterator (Ollama-specific, not shared with sse.ts)
    └── models.ts       # /api/show context-size discovery + /api/tags listing for the dynamic /model picker
```

## Decisions made

- **Streaming via async iterables, not callbacks or RxJS.** Composes naturally with the pipeline's generator.
- **No SDKs.** Direct `fetch` for each provider. Keeps deps minimal, keeps adapter logic obvious, makes prompt-cache control explicit. Revisit only if a provider's protocol becomes too painful by hand.
- **Env var name lives in config, not in code.** A user can run multiple OpenRouter keys side by side by editing `apiKeyEnv` in `~/.ye/config.json`. (Already supported in the existing config schema.)
- **One canonical Message shape.** Adapters convert at the edges. Pipeline never sees vendor-shaped data.
- **`provider.id` checks are forbidden outside `src/providers/`.** Capability-flag based dispatch only. Convention; reviewed manually. Promote to ESLint when contributors join.
- **Default config is not redefined here.** Source of truth: `src/config/defaults.ts`. This doc references field names; it does not duplicate the values.
- **Single model registry.** `src/providers/models.ts` is the only place models are listed. `/model` reads from it; the status bar reads labels from it. Adding a model is one entry, no other code changes.
- **Loader merges missing default-provider entries in-memory, never rewrites user config.** Lets new providers (Anthropic, eventually OpenAI) appear in `/provider` without forcing migrations on existing users.

## Checklist

### Phase 1 — OpenRouter
- [x] `types.ts` — Provider, ProviderInput, ProviderEvent, ProviderCapabilities, Message, ToolDefinition
- [x] `sse.ts` — generic SSE line iterator from a Response body
- [x] `index.ts` — `getProvider(id)` registry; reads `id` default from `config.defaultProvider`
- [x] OpenRouter `adapt.ts` — Ye Message[] + Tools → OpenAI-compatible body; passes `provider.order` + `allow_fallbacks` from `providerOptions`
- [x] OpenRouter `stream.ts` — SSE → `text.delta` / `tool_call` / `stop`; handles incremental tool-call argument streaming (chunks merge by `id`)
- [x] OpenRouter `index.ts` — `stream()` posts, returns async iterable
- [x] OpenRouter `getContextSize(model)` — `GET /models`, parse `context_length`; fallback to 128_000 on any failure
- [x] Reads API key from env var named in `config.providers.openrouter.apiKeyEnv`
- [x] Surfaces a clean error if the env var is missing (no silent failure)
- [x] Smoke test: a real call returns at least one `text.delta` and a `stop`
- [x] Smoke test: a tool-using prompt produces a `tool_call` event with parseable args

### Phase 3 — Anthropic
- [x] `anthropic/adapt.ts` — system param split out, content blocks, tool_use/tool_result blocks, adjacent-tool-result merge, drop `temperature` on Opus 4.7
- [x] `anthropic/stream.ts` — `event:` + `data:` SSE framing; `content_block_start/_delta/_stop` + `message_delta` + `error`; `input_json_delta` accumulator per content-block index
- [x] `anthropic/models.ts` — per-model context-size table + `rejectsSampling` guard
- [x] Prompt cache markers (`cache_control: ephemeral`) on the last system block, the last tool, and the last message
- [x] `capabilities.promptCache = true`
- [x] `MissingAnthropicKeyError` + `isMissingKeyError` discriminator surfaced from `providers/index.ts`
- [x] Default-provider auto-merge in `loader.ts` so existing user configs gain the Anthropic entry without manual edits
- [x] Cache markers beyond the system block (last tool definition, last message)
- [ ] Cache-hit assertion in conformance suite

### Phase 3 — OpenAI
- [x] `openai/adapt.ts` — Responses API format, recursive strict schema transformation, instruction split, handle reasoning effort
- [x] `openai/stream.ts` — Semantic SSE event parser, reasoning delta support, function_call item reconstruction
- [x] `openai/index.ts` — Provider implementation, missing key handling
- [x] `openai/models.ts` — Context size registry for GPT-4/5 families
- [x] Registered in `PROVIDER_IDS` and model registry

### Conformance suite (Phase 3 gate)
- [ ] Same prompt across all three: text-only round-trip
- [ ] Same prompt across all three: tool-call round-trip
- [ ] Streaming chunk count > 1 across all three
- [ ] Cache-hit assertion on Anthropic when an identical prompt repeats
- [ ] Capability flags match documented behavior (no false positives)
