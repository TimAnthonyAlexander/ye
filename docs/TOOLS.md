# Ye — Tools

Tools are how the model affects the world. Each tool is a TypeScript module exporting a definition (name, JSON Schema for args, annotations) and an `execute` function.

## Conventions

- **One file per tool.** `src/tools/<name>/index.ts`. Bigger tools may grow a folder of helpers.
- **Annotations drive scheduling.** `readOnlyHint: true` lets the dispatcher (Phase 2) run a tool in parallel and lets the permission gate auto-allow it in `NORMAL` mode. Default is sequential and prompted.
- **Errors are results, not throws.** A tool that fails returns a `ToolResult` with `error`. The model sees it. The loop continues. Only programmer errors throw.
- **Args validated at the boundary.** A JSON Schema validator runs before `execute`. Bad args → `ToolResult` with `error`, no execution.
- **Path arguments are resolved to absolute once.** The model may pass absolute, relative (to the cwd) or `~`-prefixed paths; `normalizePathArg` (`src/tools/paths.ts`) rewrites the `path` of Read/Edit/Write/Glob/Grep to absolute before the permission gate, so the gate and the tool see the same file. Never re-resolve mid-execute.
- **No tool reads `~/.ye/config.json` directly.** Settings come in via `ctx`.

## Tool definition shape

```ts
interface Tool<Args, Result> {
  name: string;
  description: string;
  schema: JSONSchema;                 // for args
  annotations: {
    readOnlyHint?: boolean;
    destructive?: boolean;
  };
  execute: (args: Args, ctx: ToolContext) => Promise<ToolResult<Result>>;
}

interface ToolContext {
  cwd: string;
  signal: AbortSignal;
  sessionId: string;
  turnState: TurnState;               // for invariants like Read-then-Edit
  log: (msg: string) => void;
}

type ToolResult<T = unknown> =
  | { ok: true; value: T }
  | { ok: false; error: string };
```

## Registered tools

`src/tools/registry.ts` is the live list: the 28 built-ins below (25 when no language server is configured — the Definition/References/SymbolSearch trio is dropped), plus one hidden tool (`TaskStop`, see Claude Code compatibility), plus any MCP tools (`mcp__<server>__<tool>`, from `src/mcp/`) appended after the built-ins in the order their servers connected.

| Tool | readOnly | Notes |
|------|----------|-------|
| Read | yes | Default 2000-line slice; `offset` + `limit` supported. Absolute, relative, or `~` paths. PNG/JPEG/GIF/WebP come back as images when the provider has vision; other binaries (PDF) are rejected. |
| Edit | no | Exact-string replace; requires prior Read of the same file in this session. `replace_all` flag. |
| Write | no | Creates or overwrites. If the file exists, prior Read required. |
| Bash | no | Default 2-min timeout, max 15 min. **No sandbox in v1**; documented gap. `run_in_background: true` starts a background shell; its output is delivered when it finishes. |
| BashOutput | yes | Read a background shell's partial output while it runs. |
| KillShell | no | Stop a running background shell. |
| Grep | yes | Wraps `rg`; falls back to a pure-Bun search when `rg` is unavailable. Modes: `content`, `files_with_matches`, `count`. |
| Glob | yes | File pattern match. Returns paths sorted by mtime. |
| Definition | yes | LSP: where the symbol at a 1-based line/column is defined. Only registered with a configured language server. |
| References | yes | LSP: every use of the symbol at a position. Only with a language server. |
| SymbolSearch | yes | LSP: workspace symbol search by name. Only with a language server. |
| Diagnostics | yes | Runs the user's configured typecheck or lint command (`verify` config); `paths` filters the reported lines. |
| TodoWrite | no | States: `pending`, `in_progress`, `completed`. Exactly one `in_progress` at a time. In-memory; flushes via session JSONL. |
| AskUserQuestion | yes | One question, 2–4 options, optional multi-select. |
| Task | no | Spawns a subagent (`explore` / `general` / `verification` / `fork`, plus custom agents). Background by default; `run_in_background: false` blocks. Sidechain transcript, single summary returned. |
| TaskOutput | yes | Re-fetch a finished background subagent's summary. Errors while it is still running. |
| KillAgent | no | Stop a running background subagent. |
| Monitor | no | Poll a `condition` shell command and/or wait for an `at` time in the background; reports when it fires. |
| KillMonitor | no | Stop a running monitor. |
| WebFetch | yes | Fetch a URL, HTML→markdown, small-model summarise. 15-min cache. HTTP auto-upgrades to HTTPS. Cross-host redirects fail closed. |
| WebSearch | yes | Web search. Provider server-side search when available (Anthropic `web_search`, or OpenRouter's server-side search); otherwise DuckDuckGo → Brave through a headless Chrome-family browser, then the same two over plain fetch (DuckDuckGo first: Brave now cloaks result links). First result line names the engine. Title + URL only; follow up with WebFetch to read content. |
| Skill | yes | Invoke a registered skill by name. Read-only metadata load; the skill body may instruct the model to call other tools. |
| SaveMemory | no | Persist a memory note under the project's memory dir; auto-selected in future sessions. |
| ForgetMemory | no | Delete a memory: its file and its `MEMORY.md` entry together. Takes the saved title or the filename from the index. |
| EnterPlanMode | no | Model-initiated request to flip *into* PLAN mode. Triggers a permission prompt. |
| SendMessage | no | Message a background subagent by id (or unique kind). Running: queued in its mailbox. Completed: resumed from its sidechain under the same id, turn budget spanning runs. Failed/killed: refused. Main chain only. |
| ScheduleWakeup | yes | `{delaySeconds 60–3600, reason, prompt?, stop?}`. One pending wakeup per session, raced as a fourth background kind; Ctrl+C or `/clear` cancels it; a user prompt does not. 300s cap headless. Main chain only. |
| ExitPlanMode | no | Writes the proposed plan to `getProjectPlansDir(projectId)/<word>-<word>.md`, then fires a permission prompt to flip out of PLAN mode. The **only state-modifying tool allowed in PLAN mode** (alongside Skill, which is read-only). |

### Notable design calls

- **Read-then-Edit invariant** is tracked in the session's in-memory state (`turnState.readFiles`, created once per session), not on disk. Each subagent sees its own invariant.
- **Bash without sandbox in v1** is a documented limitation. Until Phase 5 adds sandboxing, `AUTO` mode is close to "trust me" (only the Bash heuristic gate stands in the way). This is loud in the help text.
- **No PowerShell in v1** (Phase 6).
- **TodoWrite is in-memory.** Persists to the session JSONL via standard transcript flush. Survives resume in Phase 4.
- **Grep shells out to `rg`.** Documented dependency; install script checks for it. When `rg` is not on PATH (common on Windows), Grep switches to a pure-Bun fallback search (`src/tools/grep/fallback.ts`) instead of failing; `multiline` needs ripgrep.
- **No `dangerouslyDisableSandbox` flag in v1.** It only makes sense once we have a sandbox to disable. Phase 5.
- **`ExitPlanMode` writes before it prompts.** The plan file lands on disk in `~/.ye/projects/<hash>/plans/<word>-<word>.md` *before* the permission prompt fires. If the user denies the mode-flip, the plan stays as an orphan — which matches the "plans persist deliberately" intent. Cleanup is manual. (Alternative was write-on-accept; rejected — adds a temp-file dance for a single-user tool.)
- **Plan filename comes from `randomPlanName()`** in `src/storage/wordlist.ts`. No tool generates filenames inline.

### Claude Code compatibility

Claude models call Claude Code's tool and parameter names whatever schema they are given, so `turn.ts` rewrites each call before the permission gate: `resolveToolAlias` (`src/tools/toolAliases.ts`) for tool names, then `applyArgAliases` (`src/tools/argAliases.ts`) for parameters, then `normalizePathArg`. The gate, rules, hooks and transcript see the canonical call; history keeps the verbatim one.

- `Agent` → `Task`.
- `TaskStop {task_id | shell_id}` → KillShell, KillMonitor or KillAgent by what the id is; an id matching nothing reaches the unadvertised `TaskStop` tool, which reports what is running.
- Monitor: `command` → `condition`, `description` → `reason`, `timeout_ms` → `giveUpAfterSec` (ms → s). A `ws` WebSocket watch is refused with an explanation.
- Grep: `include` → `glob`; `head_limit` and `offset` are real params (line paging).
- Read on a path whose basename is a live background id answers with the tool that holds the output, not `file not found`.

YE.md has the reasoning for each.

## Tool pool assembly

A single function — `assembleToolPool(ctx: PoolContext)` in `src/tools/pool.ts` — returns the array of tool definitions to expose to the model this turn. `PoolContext` carries the mode, the permission rules, and optional `allowedTools` / `disallowedTools` / `webSearchAvailable` / `headless`. Steps:

1. **Base enumeration** — `listTools()`: the built-ins (minus the LSP trio with no language server) followed by connected MCP tools.
2. **`allowedTools` narrowing** — when set (subagent kinds, skill scope), keep only those names. Overlapping allowlists intersect (`narrowAllowedTools`), so a skill can never hand back a tool the surrounding scope removed.
3. **`disallowedTools` subtraction** — removes names; can only shrink the pool.
4. **Mode filtering** — PLAN keeps only its allow-list (plus read-only MCP tools); NORMAL/AUTO drop `ExitPlanMode`.
5. **Deny-rule pre-filtering** — tools blanket-denied (including `mcp__server` rules) are removed before the model ever sees them.
6. **WebSearch availability** — dropped when neither provider search nor a fallback is available.
7. **Headless filter** — `-p` runs drop `AskUserQuestion` and `EnterPlanMode`.
8. **Deduplication.**

This function is the single seam where tools reach the model. No other code enumerates tools.

## Future tools (post-v1)

Listed by phase so the roadmap is in one place. Checkbox items live in the per-phase checklist below.

- **Phase 2:** `Task` (subagent), `TaskOutput`, `TaskStop`, `EnterPlanMode` (model-initiated mode flip; the user already has Shift+Tab from v1 — this is the symmetric path for the model), `AskUserQuestion`. **All shipped.**
- **Web tools (shipped early):** `WebFetch` (fetch + html→md + small-model summarize; 15-min cache; cross-host redirects fail closed), `WebSearch` (Anthropic or OpenRouter server-side search, else DuckDuckGo → Brave through a headless browser, then over plain fetch; title+URL only). Originally Phase 6; pulled forward.
- **Phase 5:** `Skill` — **shipped**. `SaveMemory` — **shipped**. `EnterWorktree`, `ExitWorktree`, `NotebookEdit` — pending.
- **Phase 6:** `PowerShell`, `Sleep`.
- **Shipped ahead of Phase 7:** MCP server tools (`src/mcp/`, exposed as `mcp__<server>__<tool>`) and LSP navigation (`Definition`, `References`, `SymbolSearch` in `src/tools/lspTools/`), plus `Diagnostics`, `Monitor`, `SendMessage`, `ScheduleWakeup`.
- **Phase 7+:** MCP resource/auth tools (`ListMcpResources`, `ReadMcpResource`, `McpAuth`), `CronCreate`/`Delete`/`List` (KAIROS), `RemoteTrigger`, `StructuredOutput`, `REPL`, `ToolSearch`, `SendUserFile`, `PushNotification`, `SubscribePR`.

## Files

```
src/tools/
├── index.ts            # registry: getTool(name), listTools()
├── registry.ts         # the TOOLS array — single source of truth for built-ins
├── types.ts            # Tool, ToolContext, ToolResult
├── validate.ts         # JSON Schema arg validator
├── pool.ts             # assembleToolPool()
├── paths.ts            # toAbsolutePath, normalizePathArg
├── toolAliases.ts      # Claude Code tool-name aliases (Agent, TaskStop routing)
├── argAliases.ts       # Claude Code parameter-name aliases
├── format.ts
├── fs.ts
├── read/
├── edit/
├── write/
├── bash/
├── bashOutput/
├── killShell/
├── grep/               # rg wrapper + fallback.ts (pure-Bun search)
├── glob/
├── lspTools/           # Definition, References, SymbolSearch
├── diagnostics/
├── todoWrite/
├── webFetch/
├── webSearch/          # anthropic, openrouter, browser, duckduckgo, brave
├── webShared/          # shared: domainGate, etc.
├── askUserQuestion/
├── enterPlanMode/
├── exitPlanMode/
├── task/
├── taskOutput/
├── taskStop/           # hidden; reached only via toolAliases
├── killAgent/
├── sendMessage/
├── monitor/
├── killMonitor/
├── scheduleWakeup/
├── skill/
├── saveMemory/
└── forgetMemory/
```

## Checklist

### Phase 1 — V1 tools
- [x] `types.ts` — Tool, ToolContext, ToolResult
- [x] `validate.ts` — JSON Schema arg validation, returns ToolResult on failure
- [x] `pool.ts` — `assembleToolPool()` with steps 1–3 + 5 (no MCP at first; MCP tools, allowed/disallowed narrowing, WebSearch availability and headless filters added since)
- [x] `index.ts` — `getTool(name)`, `listTools()`
- [x] Tool: Read (offset/limit, default 2000 lines; absolute paths only at first, now relative and `~` via `normalizePathArg`; images when the provider has vision)
- [x] Tool: Edit (exact replace, `replace_all`, prior-Read invariant from session-lived `turnState`)
- [x] Tool: Write (overwrite ok, prior-Read invariant when file exists)
- [x] Tool: Bash (spawn with timeout, capture stdout+stderr+exit; document the no-sandbox gap in description and help)
- [x] Tool: Grep (shell out to `rg`; `install.sh` warns if missing; pure-Bun fallback when `rg` is absent; three output modes)
- [x] Tool: Glob (Bun.Glob; sort by mtime)
- [x] Tool: TodoWrite (states pending/in_progress/completed; exactly one in_progress)
- [x] Tool: ExitPlanMode (write plan to `getProjectPlansDir(projectId)/<randomPlanName()>.md` then return a result that triggers a permission prompt to flip out of PLAN mode; on denial, plan stays on disk)
- [x] Tool: WebFetch (fetch URL, HTML→markdown, small-model summarise via configured model; 15-min cache by URL; cross-host redirects fail closed; HTTP auto-upgrades to HTTPS; domain gate with built-in + config block/allow lists)
- [x] Tool: WebSearch (Anthropic server-side web_search when available, later also OpenRouter server-side search; DuckDuckGo HTML-scrape fallback; configurable via `webTools.searchFallback`; per-call `allowed_domains`/`blocked_domains`; returns title+URL only)
- [x] WebSearch browser fallback (`src/browser/`: discovery, hand-rolled CDP client, per-process profile under `~/.ye/browser/profiles`, UA de-headlessed from `Browser.getVersion`; `webTools.browser` / `webTools.browserPath`). Brave 429s Bun's `fetch` by TLS/HTTP fingerprint after about one search while curl and a real browser from the same IP are served; DuckDuckGo serves an anomaly page to curl but results to headless Chrome. Brave's per-block parser now drops url-cloaked (`/go/v1/…`) results instead of mispairing them.
- [x] `webShared/domainGate.ts` — shared domain gate (built-in blocklist, user config allow/block, per-call allow/block overrides)
- [x] Each tool: unit test against a tmpdir
- [x] Smoke test: dispatcher runs Read → Edit → Bash in a single turn against a tmpdir, transcript captures all three
- [ ] Smoke test: ExitPlanMode in PLAN mode writes a plan file, prompts, and on accept flips mode to NORMAL; on deny, mode stays PLAN and plan file remains

### Phase 2 — Subagent + model-side mode tools
- [x] AskUserQuestion (1 question, 2–4 options, multiSelect; options accept plain string OR `{label, description?}`; "Type something…" escape hatch + Esc dismissal flow)
- [x] EnterPlanMode (model-initiated flip into PLAN mode; ExitPlanMode is already Phase 1)
- [x] Task (spawns Explore / General-purpose; thin wrapper around `subagents.spawn()`)
- [x] TaskOutput, TaskStop (Task now runs subagents in the background by default; TaskOutput re-fetches a finished summary, KillAgent stops one, and `TaskStop` is an unadvertised tool reached only through alias resolution, routed to KillShell/KillMonitor/KillAgent by id)
- [x] Bash `run_in_background` + BashOutput + KillShell

### Phase 5 — Skills, worktrees, notebooks
- [x] Skill (invokes a SKILL.md, blocking; loads instructions into context). Read-only — no permission prompt in NORMAL.
- [x] SaveMemory (persists a memory note under the project memory dir; surfaces in auto-memory selection in later sessions)
- [x] ForgetMemory (removes a memory: file plus `MEMORY.md` entry, so a wrong or throwaway note stops costing a selection slot)
- [ ] EnterWorktree / ExitWorktree (git-worktree-backed isolation; auto-cleanup if no changes)
- [ ] NotebookEdit (replace/insert/delete cell modes)

### Phase 6 — PowerShell, Sleep
- [ ] PowerShell (Windows host)
- [ ] Sleep (rate-limit / poll)
