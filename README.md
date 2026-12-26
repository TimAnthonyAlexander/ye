<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="img/ye-logo-dark.svg">
    <img src="img/ye-logo-light.svg" width="200" alt="Ye">
  </picture>
</p>

<p align="center">
  The coding agent. Open-Source, with Subagents, Planning, Web-Searches, Skills, Hooks, Great Tools, Animations, Compaction, Recoverability, and much more.
</p>

<p align="center">
  <a href="https://github.com/TimAnthonyAlexander/ye/releases"><img src="https://img.shields.io/github/v/release/TimAnthonyAlexander/ye?label=release" alt="Release"></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/runtime-Bun-fbf0df" alt="Bun"></a>
</p>

<p align="center">
  <a href="docs/OVERVIEW.md">Documentation</a> ·
  <a href="https://github.com/TimAnthonyAlexander/ye/releases">Releases</a> ·
  <a href="docs/PIPELINE.md">Architecture</a> ·
  <a href="docs/SKILLS.md">Skills</a>
</p>

<p align="center">
  <img src="img/YE_Home.png" alt="Ye Home" width="800">
</p>

Works with:
- OpenRouter (DeepSeek, Gemini, OpenAI, Anthropic, GLM, Qwen, Kimi, MiniMax, …)
- Anthropic (direct)
- OpenAI (direct)
- DeepSeek (direct — full reasoning round-trip on V4 Pro / Flash)
- Ollama (local — `http://localhost:11434`, no API key required for local models)
- llama.cpp's `llama-server`, local or remote, with an optional API key
- Claude Pro/Max and ChatGPT plans (through the local [dario](https://github.com/askalf/dario) proxy — "Anthropic (Subscription)" and "ChatGPT (Subscription)")

## Install

Requires [Bun](https://bun.sh). [ripgrep](https://github.com/BurntSushi/ripgrep) is optional — Grep uses it when it is on `PATH` and falls back to a slower built-in scanner otherwise.

**Prebuilt binaries** per platform — grab the latest from [GitHub Releases](https://github.com/TimAnthonyAlexander/ye/releases):

<details><summary>macOS (arm64)</summary>

```
curl -fsSL https://github.com/TimAnthonyAlexander/ye/releases/latest/download/ye-macos -o ye && chmod +x ye && sudo mv ye /usr/local/bin/ye
```

</details>
<details><summary>Linux (x64)</summary>

```
curl -fsSL https://github.com/TimAnthonyAlexander/ye/releases/latest/download/ye-linux -o ye && chmod +x ye && sudo mv ye /usr/local/bin/ye
```

</details>
<details><summary>Windows (x64, PowerShell)</summary>

```
$dest = "$env:LOCALAPPDATA\Programs\ye"; New-Item -ItemType Directory -Force $dest | Out-Null; Invoke-WebRequest https://github.com/TimAnthonyAlexander/ye/releases/latest/download/ye-windows.exe -OutFile "$dest\ye.exe"; [Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path","User") + ";$dest", "User")
```

Restart the shell after install.
</details>

### **From source** (local dev):

```
git clone git@github.com:TimAnthonyAlexander/ye.git && cd ye
bun install
bun run build
```

## Usage

```
ye
```

Ye opens in the current directory, streams model output, prompts before state-modifying tool calls. It runs full-screen on the terminal's alternate screen: the input stays at the bottom and the transcript scrolls with PgUp/PgDn and the mouse wheel.

Slash commands include `/help`, `/mode`, `/model`, `/provider`, `/config` (edit settings in place), `/doctor` (check ripgrep, browser, config, key, storage, version, language servers), `/diff` (uncommitted changes), `/export` (transcript to a text file), `/resume`, `/rewind`, `/compact`, `/cost`, `/usage`, `/agents`, `/monitors`, `/mcp` and `/lsp`. `/help` lists them all.

### In action

The first launch asks where your model runs, then walks you through the sign-in or key:

![Welcome](img/YE_Welcome.png)

`@`-mention files from the project index:

![Mention picker](img/YE_Mention.png)

Routine calls fold into one line while the model's reasoning streams live:

![Working](img/YE_Working.png)

Answers cite the code they came from:

![Answer](img/YE_Answer.png)

Edits show word-level diffs:

![Editing](img/YE_Editing.png)

Subagents run in the background. Press `↓` to see them:

![Background agents](img/YE_Agents.png)

Open one to watch its live transcript, and type to steer it:

![Steering a subagent](img/YE_Steer.png)

End-to-end: ask Ye to build a site, get a finished result:

![Result website hero](img/YE_Result_Website_Hero.png)

**Modes** — `Shift+Tab` switches between AUTO and PLAN:

- **AUTO** — default. Tools auto-allow without a prompt, except Bash commands the risk heuristic flags (turn off with `permissions.heuristicGating: false`). Bash has no sandbox yet.
- **PLAN** — read-only plus `ExitPlanMode`. Model proposes a plan, you accept it, mode flips back to AUTO. Plans persist under `~/.ye/projects/<hash>/plans/`.
- **NORMAL** — opt-in. State-modifying tools prompt (y/n); read-only auto-allow. Set `permissions.defaultMode: "NORMAL"` to start in it and put it back in the `Shift+Tab` cycle, or use `/mode normal` for one session.

Per-session override: `ye --mode AUTO` (or `NORMAL` / `PLAN`).

**CLI flags**:

- `ye --resume [sessionId]` — resume the last session (or a specific one). `ye --continue` resumes the most recent without picking.
- `ye --mode AUTO|NORMAL|PLAN` — start in a specific mode.
- `ye --model <id>` / `ye --provider <id>` — use a model or provider for this run only (never saved).
- `ye -p "<prompt>"` — headless one-shot. Streams to stdout, exits when done. No TTY needed. A piped or redirected stdin (`echo "prompt" | ye`) works the same way. `--output-format text|json|stream-json` picks the output shape.
- `ye --max-budget-usd <n>` — stop the session once it has spent this much.
- `ye --update` — self-update to the latest release binary for this platform.
- `ye -h` / `ye -v` — help and version.

**Project notes** — reads the first of `CLAUDE.md`, `YE.md` or `AGENTS.md` found in the project root. 
Project memory and sessions under `~/.ye/projects/<hash>/`, keyed by a stable hash of the project root.

## Tools

28 built-in tools (25 when no language server is configured, since the LSP navigation tools are dropped), plus any tools from connected MCP servers. The core set:

| Tool | What it does |
|------|--------------|
| **Read** | Read a file (default 2000 lines, `offset` + `limit` for slicing). Absolute, `~`-prefixed, or relative to the working directory. |
| **Edit** | Exact-string replace. Requires a prior Read of same file. `replace_all` flag. |
| **Write** | Create or overwrite. If the file exists, prior Read is required. |
| **Bash** | Run a shell command in your own zsh or bash, with your aliases and functions. 2-min default timeout, 15-min max. |
| **Grep** | Wraps `rg`, with a pure-Bun fallback when `rg` is missing. Three modes: content, files-with-matches, count. Type/glob filters. |
| **Glob** | File pattern match, sorted by mtime. Skips noise dirs (node_modules, .git, etc.). |
| **TodoWrite** | Lightweight task list. Exactly one `in_progress` at a time. |
| **Task** | Spawn an isolated subagent (explore, general, verification, fork, or a custom agent). Runs in the background by default. Sidechain transcript, summary returned. |
| **WebFetch** | Fetch URL, HTML→markdown, small-model summarise. 15-min cache. Cross-host redirect detection. |
| **WebSearch** | Search the web. Anthropic or OpenRouter server-side search where available; otherwise DuckDuckGo/Brave, scraped through a headless browser when one is found. Title + URL only. |
| **Skill** | Invoke a named user/project skill for specialised instructions. Read-only metadata load. |
| **SaveMemory** | Persist a memory note. Writes to project memory store, auto-selected in future sessions. |
| **AskUserQuestion** | Ask the user a structured 2-4 option question with an optional multi-select. |
| **EnterPlanMode** | Request a switch INTO PLAN mode. Triggers a permission prompt. |
| **ExitPlanMode** | Write plan and prompt to leave PLAN mode. Only state-modifying tool allowed in PLAN. |

The rest: **BashOutput** / **KillShell** for background Bash tasks; **TaskOutput**, **SendMessage** (message or resume a background subagent — you can also steer one from the UI) and **KillAgent** for subagents; **Monitor** / **KillMonitor** to watch a condition or a time in the background (listed under `/monitors`); **ScheduleWakeup** to resume the conversation after a delay; **ForgetMemory**; **Diagnostics** (runs the configured typecheck or lint command); and the language-server tools **Definition**, **References** and **SymbolSearch** (see `/lsp`). MCP servers are managed with `/mcp`.

Read-only tools (Read, Grep, Glob, WebFetch, WebSearch, Skill, AskUserQuestion, BashOutput, TaskOutput, Diagnostics, Definition, References, SymbolSearch, ScheduleWakeup) auto-allow in NORMAL mode. Everything else prompts.

## Providers

One canonical `Provider` interface; vendor differences live behind it. Tool-call format normalization happens in the provider module — the rest of Ye never sees vendor-shaped data.

- **OpenRouter** — default. Streams via SSE, OpenAI-compatible tool calls, context window discovered via the `/models` endpoint. Per-model reasoning preservation policy (`required` / `preserve` / `reject`) with consistency-strip-all enforcement. Routing strategy via `/routing` — `cheapest` (default), `fastest`, `latency`, or `sticky` (pins to first-responding upstream per model).
- **Anthropic direct** — native tool-use blocks, prompt caching at the static/dynamic boundary. Uses `ANTHROPIC_API_KEY`.
- **OpenAI** — latest **Responses API v1** (GPT-4.1/5 family). Interleaved reasoning & strict schema. Uses `OPENAI_API_KEY`.
- **DeepSeek direct** — native V4 Pro (`deepseek-v4-pro`) / Flash (`deepseek-flash`) at `api.deepseek.com`. Full 1M context, full `reasoning_content` round-trip on tool-call sub-loops (the canonical path for V4 Pro reasoning; OpenRouter strips reasoning fields on every V4 Pro upstream except DeepInfra at 66k ctx — see [`docs/REASONING_STORING.md`](docs/REASONING_STORING.md) for the empirical matrix). Uses `DEEPSEEK_API_KEY`.
- **Ollama** — local models via `http://localhost:11434`. NDJSON streaming, native tool calling on supported models (qwen3, llama3.1+, mistral-nemo, etc.), context size discovered via `/api/show`. `/model` lists locally pulled models via `/api/tags`. No API key required for local; `OLLAMA_API_KEY` honored for cloud routes. Local models receive a compact system prompt (~5.8× smaller) tuned for their tighter instruction-following budget.
- **llama-server** (`llama`) — llama.cpp's own server, on this machine or another one, through its OpenAI-compatible `/v1/responses` endpoint. Set it up from inside Ye: `/provider llama url http://host:8080` saves the address, `/provider llama key` asks for the server's `--api-key` without echoing it, `/provider llama status` shows what the server serves and its context size, and `/provider llama` switches to it. The context size comes from the server, and a window under 64k gets the compact system prompt. Ye switches the model's thinking off for its own internal calls.
- **Anthropic (Subscription)** — Claude on a Pro/Max plan instead of a per-token API bill, through [dario](https://github.com/askalf/dario). No API key. See below.
- **ChatGPT (Subscription)** (`dario-openai`) — the same dario proxy on a ChatGPT plan, speaking the OpenAI Responses API to the Codex backend. No API key.

Set the active provider and model in `~/.ye/config.json`, or switch mid-session with `/provider` and `/model`. Reasoning traces captured from any provider are persisted as `Message.reasoning_details` in the session transcript and replayed on `/resume` and `/rewind`; stripped on `/model` and `/provider` switches because signatures and encrypted blobs are model-version-bound.

### Anthropic (Subscription)

If you already pay for Claude Pro or Max, `/provider` → **Anthropic (Subscription)** runs Ye on that plan rather than on a separate per-token API bill.

It works through [dario](https://github.com/askalf/dario), a local proxy that speaks the standard Anthropic Messages API on `http://localhost:3456` and re-authenticates each request with your own subscription OAuth token. Because its client-facing surface is the standard API, Ye reuses the Anthropic adapter and stream parser unchanged — the provider differs only in base URL, key handling, model namespace, context sizes and capabilities.

Selecting it walks the whole setup, one confirmation per step:

```
/provider → Anthropic (Subscription)
  dario missing?      → install it        (npm install -g @askalf/dario)
  proxy not running?  → start it          (dario proxy, detached)
  no usable account?  → log in            (dario login, terminal handed over)
```

Nothing is installed, started or authenticated without an explicit yes, and every step shows the exact command first. If dario already has credentials — it reads Claude Code's, from `~/.claude/.credentials.json` or your OS keychain — the login step never fires. Declining the install cancels the switch; declining anything after it still switches and leaves you a one-line hint, the same way Ye treats a dead Ollama daemon. The install goes to your global npm prefix rather than `~/.ye`, because `dario` has to be on your `PATH` to be usable outside Ye.

Models are dario's namespace, not the raw API's: Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2, Fable 5.1, Opus 5, Sonnet 5, Fable 5, Opus 4.8 and Haiku 4.5, each of the non-Haiku models also offered as a `[1m]` long-context variant. `[1m]` is a client-side label — the proxy strips it and rides the `context-1m` beta — so a plain id is 200K and a `[1m]` id is 1M.

Two deliberate differences from the API-key provider. `WebSearch` falls through to Ye's own Brave/DuckDuckGo engines, because the subscription OAuth path carries no server-side `web_search` tool. And these turns are absent from the pricing table on purpose: a flat-fee plan has no per-token dollars, so `/cost` and `/usage` record nothing rather than inventing a number, and `/cost` says why.

**Verifying it's actually on your subscription.** Anthropic classifies every response with an `anthropic-ratelimit-unified-representative-claim` header, and dario surfaces it:

```bash
dario usage
# or, for just the number that matters:
curl -s localhost:3456/analytics | jq .allTime.billingBucketBreakdown
```

`subscription` counts requests billed to your 5h/7d plan window. `api` and `extra_usage` are the two you want pinned at zero. dario's overage guard is on by default and halts the proxy with a 503 on the first `overage` response until `dario resume` or a 30-minute cooldown, so a drift into paid billing stops traffic instead of quietly running up a bill.

dario is independent, unofficial and third-party — not an Anthropic product, and not affiliated with Ye. Using a subscription from tools other than Claude Code is outside what Anthropic's own client does, and only Anthropic can say whether that carries account risk. Ye states this in the consent prompt before installing anything.

## Configuration

`~/.ye/config.json` controls the default provider, default model, permission rules, the auto-compact threshold (default 80% of the context window), and the env-var name to read each provider's key from. Permission rules use a small glob — `Bash(rm:*)` style — and deny always overrides allow.

## Memory & sessions

Everything Ye writes lives under `~/.ye/`:

- **Notes hierarchy** — managed (`/etc/ye/CLAUDE.md`) → user (`~/.ye/CLAUDE.md`) → project (first of `CLAUDE.md`, `YE.md`, `AGENTS.md`) → local (`YE.local.md`, gitignored). Concatenated into context in order.
- **Auto-memory** — Ye always sees a one-line summary of everything you told it to remember, and loads the full notes that fit each message. No embeddings, no vector DB. Plain Markdown, version-controllable.
- **Sessions** — append-only JSONL per session under `~/.ye/projects/<hash>/sessions/`. One event per line; replays are exact.
- **Plans** — saved as `<word>-<word>.md` for memorability.
- **Cross-session prompt history** — `~/.ye/history.jsonl`, scrollable with up-arrow.

Disk is never destructively edited. Compaction reshapes the in-memory history only and writes nothing back; the original transcript stays intact.

## Subagents

Ye's defense against context blowup. Subagents run the same pipeline with isolated state, write their own sidechain transcript, and return a single summary string to the parent — full subagent history never enters parent context.

- **Explore** — codebase search, read-only (Read/Glob/Grep, plus Definition/References/SymbolSearch with a language server). Takes a `thoroughness` param (`quick` / `medium` / `very_thorough`).
- **General** — Read, Edit, Write, Bash, Grep, Glob and TodoWrite; runs in AUTO mode. Spawned via the Task tool with `kind: "general"`.
- **Verification** — narrow, post-change verification subagent. Used to sanity-check a finished change without polluting the main transcript.
- **Fork** — inherits a copy of the current conversation instead of starting fresh.
- **Custom agents** — markdown agent definitions under `.ye/agents/` or `~/.ye/agents/`; Claude Code's `.claude/agents/` are picked up too.

Task runs subagents in the background by default (`run_in_background: false` blocks until it finishes). `SendMessage` talks to a running or finished subagent.

## Skills

Skills are pre-written procedural recipes that extend Ye's behavior for specialised tasks — frontend design conventions, release workflows, language-specific patterns.
They live as markdown files under `~/.ye/skills/` (per-user) or `.ye/skills/` (per-project, committed to git).
Ye ships with built-in skills and consumes externally-authored ones from GitHub marketplaces.
Installing a skill copies its SKILL.md and supporting files into the skills directory; a restart loads it into the registry.

You can ask Ye to find a skill online and to install it. Or also to create one from your preferences or descriptions.

---

Ye is under active development. The last 50 commits were done with Ye itself.
