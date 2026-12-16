# Reasoning replay: send Claude's thinking and OpenAI's reasoning back

## Problem

Ye drops the model's reasoning after every response, on two providers:

- **Anthropic and dario.** Before a tool call Claude writes a thinking block that carries a `signature`. The API expects that block back, unchanged, at the start of the same assistant message on the next request. `src/providers/anthropic/stream.ts` ignores `signature_delta` and never emits the block, and `adapt.ts` never writes one. So after every tool call Claude sees its call and the result, but not why it made the call. It re-derives its plan at each step of a tool loop.
- **OpenAI and dario-openai.** With `store: false` the Responses API returns reasoning as encrypted output items that the client passes back as input on the next request. `src/providers/openai/adapt.ts` asks for them (`include: ["reasoning.encrypted_content"]`), but `stream.ts` never keeps them and `adapt.ts` never sends them back. YE.md's claim of an "encrypted reasoning round-trip" for `openai` has been wrong since before the 2026-12 catch-up.

Neither causes an error, because the APIs accept a history without these blocks. The cost is answer quality in long tool chains, plus repeated reasoning that is paid for again each step.

## What already exists

The OpenRouter provider already round-trips reasoning, and the plumbing is generic:

- `ReasoningDetail` in `src/providers/types.ts` has a `reasoning.text` variant (with an optional `signature`), a `reasoning.encrypted` variant (`data`) and a `reasoning.summary` variant, each tagged with a `format` (`anthropic-claude-v1`, `openai-responses-v1`, …).
- `Message.reasoning_details` carries the details on assistant messages.
- A provider emits `{type: "reasoning.complete", details}`. `dispatch.ts` turns that into `model.reasoningDetails`, `turn.ts` (`buildAssistantMessage`) attaches it to the assistant message, and the event is written to the session JSONL.
- `src/storage/replay.ts` restores `reasoning_details` on `--resume` and `--continue`.

So nothing new is needed in storage or the pipeline. Only the Anthropic and OpenAI providers have to fill the field and read it back.

## Research findings (2026-12-16)

Sources: the Claude API skill's model-migration guide (sections "Breaking change 3" under Fable 5.1, Opus 5.5 and Fable 5.2), the dario 6.30.5 package source, and the OpenAI GPT-6.2 migration guide.

### Anthropic: the history-editing check ("preserved thinking")

- A thinking block's `signature` covers the conversation before it: the top-level `system`, the set of `tools`, and every earlier message, all byte-identical. Each block also chains to the previous one. If anything before a block changes, that block and every later block are invalid.
- **These keep blocks valid:**
  - Append-only history, including appended `role: "system"` messages.
  - Removing a leading run of thinking blocks (oldest first), a trailing run, or all of them.
  - Reordering `tools` without changing them.
  - Changing any parameter outside `system`, `tools` and `messages`: `max_tokens`, `output_config.effort`, `tool_choice`, `cache_control` markers.
- **These break later blocks:**
  - Editing or removing a message in the middle.
  - Changing `system`.
  - Adding or removing a tool.
  - Keep-tail compaction, where retained turns are replayed with their blocks after a summary.
- **Enforcement:**
  - On Fable 5.2 a mismatch is a 400 on every account.
  - On Opus 5.5, Sonnet 5.5, Haiku 5.5 and Fable 5.1 it "might or might not" be a 400.
  - Older models don't run the check.
- **The safety valve:** send the beta header `anthropic-beta: thinking-binding-controls-2026-08-01` and set `thinking.block_binding.prefix_mismatch_behavior: "drop_block"`.
  - The API then drops the first mismatched block and every later one, up to the next compaction block, and the request proceeds.
  - Each drop is listed in the response's top-level `input_transformations` as `{type: "thinking_dropped", reason, path}`. The reasons are `prefix_binding_mismatch`, `model_binding_mismatch` or `organization_binding_mismatch`.
  - When streaming, the list arrives on `message_start.message`, and again in the final `message_delta` after a server-side fallback.
  - It applies to that request only, so it has to be sent on every request.
- **Request-shape rules:**
  - Sending `block_binding` without the header is a 400 (`Extra inputs are not permitted`).
  - `block_binding` is accepted only with `thinking.type: "adaptive"`, never with `"enabled"`.
  - Models that don't run the check accept it and report only model-binding drops.
- **Model switches** (`/model`, the cheap model, a server-side fallback): blocks the new model can't read are dropped silently and are not billed. Don't strip them by hand.
- **Other replay rules:**
  - Pass `thinking` blocks back unchanged, including empty ones (the text is empty under `display: "omitted"`).
  - Pass `redacted_thinking` blocks back too.
  - Never edit a block's text or signature.
- **Cost:** replayed thinking counts as input tokens, mostly as cache reads. A dropped block changes the cached prefix from its position onward.

### dario

- On the passthrough path Ye uses, dario forwards the client's `anthropic-beta` unchanged and only prepends `oauth-2025-04-20` (`dist/proxy.js:6681-6688`). The binding beta reaches Anthropic.
- dario expects thinking to be sent back. `dist/thinking-binding.js` reads `input_transformations` and logs dropped blocks, including the `organization_binding_mismatch` a multi-seat pool causes when it moves a conversation between accounts.
- **Edge case:** if the upstream answers `Unexpected value(s) ... for the anthropic-beta header`, dario retries once without the rejected flag (`dist/proxy.js:7045-7081`). The body would still carry `block_binding`, so that retry fails with a 400. That is not expected on the OAuth path, but if it shows up in testing, Ye should strip `block_binding` and retry without the header.

### OpenAI (Responses, `store: false`)

- Reasoning arrives as output items `{type: "reasoning", id, encrypted_content, summary}`. Send them back as input items, unchanged and in their original position, before the `function_call` items of the same response.
- On GPT-6.2+, reasoning items are discarded silently after a mid-conversation history edit or a model downgrade. There is no error, so no safety valve is needed.
- The dario ChatGPT route (`POST /v1/responses`) passes `include` and `reasoning` through verbatim, and `input` is on its field allowlist, so the same code covers `dario-openai`.

## What breaks the prefix in Ye today

None of these errors once `drop_block` is in place; they only lower how often thinking survives.

| Source | Effect |
|---|---|
| `microcompact`, `snip` (`src/pipeline/shapers/`) | Edit or remove messages in the middle: every later block is dropped |
| `contextCollapse`, `autoCompact`, `/compact`, idle compaction | Replace history with a summary. If nothing is kept after the summary, there is nothing to drop. Check whether any shape keeps a tail (keep-tail breaks). |
| Auto-memory (`assemble.ts`, `buildMemoryBlock(state.selectedMemory)`) | Lives in the top-level system prompt and is re-selected per user prompt. Blocks survive within one prompt's tool loop but are dropped at the next user prompt whenever the selection changes. |
| Tool pool changes (skill narrowing, PLAN mode, LSP tools appearing after an install) | Changes the tool set, so all blocks are dropped |
| `gitStatus.ts`, lazily loaded notes, verify failures, background reminders | Appended as user messages and never removed: fine |
| Ghost-wait popping a trivial reply, `/rewind` | Remove a trailing run: fine |

## Design

### 1. Anthropic and dario (`src/providers/anthropic/`)

- **`stream.ts`:**
  - Track thinking blocks by index: `content_block_start` (`thinking` / `redacted_thinking`), `thinking_delta`, then `signature_delta`.
  - At the end of the message, emit `reasoning.complete` with `reasoning.text {text, signature, format: "anthropic-claude-v1"}`. A `redacted_thinking` block becomes `reasoning.encrypted {data, format: "anthropic-claude-v1"}`. Keep the order.
  - Keep streaming `reasoning.delta` for the live tail as today.
  - Read `input_transformations` from `message_start.message`, and from the final `message_delta` after a fallback. Emit a new provider event (e.g. `reasoning.dropped {count, reasons}`).
  - On the batch path, read the same from the buffered message.
- **`adapt.ts`:**
  - When an assistant message has `reasoning_details` in the `anthropic-claude-v1` format, write them first in that message's content: `{type: "thinking", thinking, signature}` and `{type: "redacted_thinking", data}`. Write them byte-for-byte, with no trimming and no re-encoding.
  - Ignore details in any other format, since they come from another provider after a `/model` switch.
  - **Do not** drop blocks for a model change within Anthropic; the API does that for free.
- **Binding control:** whenever the request sends `thinking.type: "adaptive"` and the history carries at least one thinking block, add the beta `thinking-binding-controls-2026-08-01` and `thinking.block_binding: {prefix_mismatch_behavior: "drop_block"}`.
  - Merge the beta with the existing beta list (server-side fallbacks already add one).
  - Never send it when thinking is omitted: Opus 5.5 and Fable with reasoning off, and Haiku 4.5. `block_binding` needs an explicit `adaptive`, so for those models either send `{type: "adaptive"}` explicitly with the binding, or skip it. Decide per `THINKING_SPECS` in `anthropic/models.ts`.
- **Cache breakpoints:** `cache_control` cannot go on a thinking block. The "last message block" breakpoint in `adapt.ts` must skip `thinking` and `redacted_thinking` blocks.

### 2. OpenAI and dario-openai (`src/providers/openai/`)

- **`stream.ts`:**
  - On `response.output_item.done` with `item.type === "reasoning"`, collect `{id, encrypted_content, summary}`.
  - At completion, emit `reasoning.complete` with `reasoning.encrypted {id, data: encrypted_content, format: "openai-responses-v1"}`, plus `reasoning.summary` entries if useful.
- **`adapt.ts`:** for an assistant message with `openai-responses-v1` details, emit `{type: "reasoning", id, encrypted_content, summary: []}` input items before that message's `function_call` items and its text output. Ignore other formats.
- **Fix YE.md's round-trip claim** once this lands.

### 3. Pipeline and UI

- **Dropped-block notice:** turn `reasoning.dropped` into a dim notice the same way `recovery.retry` is (`src/components/notices.ts`). Show at most one line per turn, e.g. `✻ 3 thinking blocks dropped · history changed`. Count `model_binding_mismatch` separately and don't flag it, because a model switch makes it expected.
- **Headless:** add the drops to the run summary, or leave them out of stream-json. Decide when implementing; the stream-json allowlist would need a new event type.

### 4. Follow-up (optional, separate change): move auto-memory out of the system prompt

- **Why:** this makes thinking survive from one user prompt to the next, not just within a tool loop, and raises the prompt-cache hit rate.
- **How:** put the selected memories into an appended message at the start of each user prompt, and freeze the top-level `system` for the session.
  - A `<system-reminder>`-style user text block works on every provider.
  - Mid-conversation `role: "system"` messages are cleaner, but not every Claude model supports them (Sonnet 5 doesn't).
- Selection itself stays as it is.

### 5. Not in scope

- **Tool-pool stability** (declare the full set and use the `tool_addition` / `tool_removal` beta). That is a bigger change with its own beta.
- **Server-side compaction** (`compact-2026-09-04`) replacing Ye's summariser.

## Tests

No network; fake streams and request bodies, in the style of `anthropic/stream.test.ts` and `openai/adapt.test.ts`.

- **Anthropic stream:** thinking with deltas and signature, a redacted block, and order preserved. `input_transformations` is parsed from `message_start` and the final `message_delta`, and the batch path is parsed too.
- **Anthropic adapt:**
  - Blocks are emitted first, byte-identical.
  - Other-format details are ignored.
  - Beta and `block_binding` are sent only with adaptive thinking and a history that carries blocks.
  - No `cache_control` lands on a thinking block.
  - The beta list merges with the fallback beta.
- **OpenAI stream and adapt:** a reasoning item is captured, re-emitted before `function_call` items, and the `dario-openai` allowlist still passes `input` through.
- **Replay:** a session JSONL with Anthropic and OpenAI reasoning details round-trips through `replay.ts`.
- **Notices:** drop counting and the per-turn coalescing.

## Verification against a real endpoint

Needs Tim's go-ahead. dario is flat-fee on the subscription, but nothing is sent without asking.

1. **dario Claude, Opus 5.5:** a prompt that makes several tool calls. Confirm the next request carries the thinking blocks with signatures, the response has an empty `input_transformations`, and dario's log shows no drops.
2. **Same session:** force a microcompact (low `compact.microcompactThreshold`). Confirm the request succeeds with `thinking_dropped` / `prefix_binding_mismatch` entries and Ye shows the notice.
3. **dario-openai, gpt-6.2-sol:** a tool loop. Confirm the reasoning items are sent back and the backend accepts them.
4. **Anthropic API key provider:** only if Tim approves the metered calls (one short session).

## Open questions

- Should `drop_block` drops be shown at all, or only logged? The notice is cheap, but it fires after every shaper run.
- Which compaction shapes keep a tail? If any do, strip thinking from the retained turns rather than rely on `drop_block`, so the summary turn doesn't always cost every later block.
- Haiku 4.5 sends no thinking, so it has nothing to replay. Confirm it stays that way.
