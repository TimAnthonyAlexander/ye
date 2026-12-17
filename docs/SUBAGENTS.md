# Ye — Subagents

Subagents are Ye's defense against context blowup. They run the **same pipeline** with their own state, write their own JSONL, and return a *summary* to the parent — not their full transcript.

Definitely v2 territory. This doc is the design so Phase 2 is a thin step, not a rewrite.

## Built-in types

Phase 2 + 3 shipped: **Explore, General-purpose, Verification**, later **Fork** and custom agents. Phase 5: Statusline-setup.

| Type | Purpose | Tools | Status |
|------|---------|-------|--------|
| Explore | Codebase search/exploration. Read-only. | Read, Glob, Grep, Definition, References, SymbolSearch | shipped |
| General-purpose | Multi-step research / open-ended task. | Read, Edit, Write, Bash, Grep, Glob, TodoWrite; runs in AUTO inside the subagent. | shipped |
| Verification | Verifies completion against the original plan. Adversarial — does not trust the implementer. | Read, Glob, Grep, Bash, Diagnostics | shipped |
| Fork (`fork`) | Same toolset as General-purpose, but starts from a copy of the parent's current conversation instead of a fresh context. Refused when the parent has no history yet. | as General-purpose | shipped |
| Statusline-setup | Help configure Ye's status line. | minimal | Phase 5 |
| Custom | `.ye/agents/*.md` and `.claude/agents/*.md` (user + project) with YAML frontmatter — Claude Code's `.claude/agents/` dirs are read unconditionally, and there an agent is identified by its frontmatter `name` (filename need not match). | per-frontmatter | shipped |

> **PLAN-the-mode lives in `src/permissions/`. Plan-the-subagent is intentionally absent.** Planning is the user's primary mode flip via Shift+Tab; a separate Plan subagent preset would duplicate that responsibility with a worse UX.

Explore takes a `thoroughness` param: `quick` | `medium` | `very_thorough`. It is only a hint line added to the prompt (`quick` and `very_thorough` add one; `medium` adds nothing) — it does not change the turn budget. Every kind gets `maxTurns.subagent` (default 100) unless a custom agent's frontmatter sets `maxTurns` or the Task call passes `max_turns` (1–500; 500 is the hard ceiling).

Built-in kinds run on the session's current model; only a custom agent's `model:` frontmatter changes it.

## Isolation modes

| Mode | Mechanism | Phase | Default |
|------|-----------|-------|---------|
| In-process | Shared filesystem, isolated conversation | Phase 2 | yes |
| Worktree | Git worktree (filesystem isolation) | Phase 5 | no |
| Remote | Remote execution | deferred | no |

In-process is enough for most tasks. Worktree-mode is the right call when an agent does destructive edits we want to throw away.

## Spawn → run → return contract

1. Parent's pipeline emits a `Task` tool call with `{ kind, prompt, thoroughness?, max_turns?, run_in_background? }`. `run_in_background` defaults to true: Task returns a task id at once and the summary is delivered to the parent when the subagent finishes; `false` blocks and streams progress until done.
2. Storage opens a *sidechain* JSONL: `~/.ye/projects/<hash>/sessions/<parentId>/sidechains/<subId>.jsonl`.
3. A new pipeline runs with the subagent's own settings, tools, context, and abort signal.
4. On completion: subagent returns a single string (its final assistant text). The parent gets that string as the `Task` tool result (foreground) or as a delivered notification (background; `TaskOutput` re-fetches it later). **Full subagent history never enters parent context.** This is the whole point.
5. Resume: `SendMessage {to, message}` to a background subagent that already completed replays its sidechain into history, appends the message, and runs it again in the background under the same id, appending to the same sidechain. The turn budget (`maxTurns.subagent`, clamped per kind) spans every run. Failed and stopped agents are refused. The transcript composer takes the same path, so the user can resume one too. A running agent gets the message in its mailbox instead.

Custom agent frontmatter also honours `effort` (low…max, overrides `defaultModel.effort` for that agent) and `omitClaudeMd`. Custom agents get the project notes hierarchy (`CLAUDE.md` / `YE.md` / `AGENTS.md`) appended to their prompt, as Claude Code's do; `omitClaudeMd: true` skips it. Built-in kinds never get notes.

A subagent never raises a permission prompt: a would-prompt call is denied with a result saying no one could be asked (see PERMISSIONS.md).

## Coordination

Many background subagents can run concurrently (one background manager per session, `src/subagents/background.ts`); `KillAgent` stops one. No file locking yet — POSIX `flock` coordination is still Phase 5.

`SendMessage` steers a running agent (the message lands in its mailbox) or resumes a completed one (see step 5 above). In the UI, running background agents are listed in a tab bar (`src/components/subagentTabBar.tsx`): open one to watch its transcript and type into its steer composer, or kill it. `/agents` lists the available kinds with their source, tools and turn budget.

## Recursion guard

Subagents cannot spawn subagents, message them (`SendMessage`), or schedule wakeups (`ScheduleWakeup`) — each tool refuses without the parent-only `subagentContext`. Stays simple, prevents loops. Phase 5 may relax this with an explicit depth budget (max 2 levels).

## SkillTool vs Subagent (the cost line)

| | Context cost | When |
|--|--------------|-------|
| Skill (Phase 5) | Low — instructions injected into current context | When the task is about *how* to do something the parent should do |
| Subagent (Phase 2) | High — new context window, ~7× tokens for agent teams | When the task should *not* pollute parent context |

Stated explicitly so future-Ye doesn't reach for the subagent when a Skill would do.

## Permission override rule (Phase 5)

Subagent `permissionMode` applies UNLESS parent is in `bypassPermissions`/`acceptEdits`/`auto`. Explicit user decisions always take precedence. (Same rule as Claude Code.) Today it is simpler: every subagent runs in AUTO regardless of the parent's mode (`src/subagents/isolate/inProcess.ts`), and any call that would still prompt is denied.

## Files

```
src/subagents/                  # Phase 2
├── index.ts                    # public API: spawn() (plus catalogue re-exports)
├── types.ts                    # SubagentSpec, SubagentResult
├── catalogue.ts                # built-in + custom agents, resolveAgent(), turn budgets
├── background.ts               # per-session background manager (concurrent runs, resume)
├── mailbox.ts                  # SendMessage steering queue
├── forkSeed.ts                 # copies parent history for kind="fork"
├── custom/                     # load.ts + parse.ts: markdown agent files
├── kinds/
│   ├── explore.ts              # tools, base prompt, thoroughness hint
│   ├── general.ts
│   ├── fork.ts
│   └── verification.ts         # narrow post-change verifier
├── isolate/
│   ├── inProcess.ts
│   └── worktree.ts             # Phase 5
└── sidechain.ts                # sidechain JSONL writer (uses storage.session under the hood)
```

The `Task` tool lives in `src/tools/task/` — wire-only, calls into `subagents.spawn()`. No subagent logic in the tool.

## Decisions made

- **Subagents reuse the pipeline.** No parallel implementation. The same `queryLoop` runs with a different `TurnState` seed (different tools, transcript handle, system prompt slice).
- **Sidechain transcripts live under the parent's session folder.** Easy to find, easy to clean up, parent transcript references the sidechain ids.
- **Return value is a string.** Not structured data. The parent's loop sees the same shape it sees from any other tool. Structured returns are a Phase 5+ thing if ever.
- **No subagent-spawns-subagent in Phase 2.** Simpler, prevents loops. Revisit only if a real use case appears.
- **Permission inheritance was planned as "inherit parent's mode"; shipped as "always AUTO".** Custom agent `permissionMode` overrides come in Phase 5 with the full mode set.

## Checklist

### Phase 2 — Subagents v1
- [x] `types.ts` — SubagentSpec, SubagentResult (single summary string)
- [x] `sidechain.ts` — sidechain JSONL writer (delegates to `storage.session` for the file handle) — implemented as `openSidechainSession` in `storage/session.ts`; no separate `subagents/sidechain.ts` needed
- [x] `inProcess.ts` — runs `queryLoop` with isolated state, tools, abort signal, transcript handle
- [x] `kinds/explore.ts` — Explore prompt, tool set (Read/Glob/Grep, later the LSP trio), thoroughness param (shipped as a prompt hint, not a max-turns mapping)
- [x] `kinds/general.ts` — General-purpose prompt, configurable tool set
- [x] Tool: `Task` (in `src/tools/task/`) — thin wire to `subagents.spawn()`; no logic
- [ ] `index.ts` — `spawn()`, `wait()`, `abort()` — only `spawn()` shipped; wait/abort were never added. Background runs (now the default) are managed by `background.ts` instead: delivery on completion, `TaskOutput`, `KillAgent` (parent's `AbortSignal` still flows through `SpawnContext.signal` for cancellation)
- [x] Recursion guard: subagent context flag prevents nested `Task` calls (structural — Task is excluded from `allowedTools`, so it's never in the subagent's pool)
- [ ] Subagent inherits parent's permission mode in Phase 2 — DIVERGED: subagents always run in AUTO because permission prompts can't bubble out of a subagent run (a would-prompt call is denied). The user's approval of the Task call is the trust boundary. Revisit in Phase 5 when prompts can bubble.
- [x] Smoke test: parent runs Explore against the Ye repo, gets a non-empty summary; parent's pre-Task vs post-Task message count differs only by the single Task tool result (no leaked sidechain history) — verified with stub provider

### Phase 3 — Verification (shipped)
- [x] `kinds/verification.ts` — adversarial verifier; ships with the anti-skipping prompt (see Phase 5 row in design)
- [x] Wire Verification into the `Task` tool's allowed types (`isSubagentKind` accepts `"verification"`)

### Phase 5 — Worktree + custom agents + statusline-setup
- [ ] `worktree.ts` — git worktree setup/teardown, auto-cleanup if no changes were made
- [x] `.ye/agents/*.md` / `.claude/agents/*.md` parser (`src/subagents/custom/`) — shipped with frontmatter `name`, `description`, `tools`, `model`, `maxTurns`, `effort`, `omitClaudeMd`; `permissionMode`, `hooks`, `isolation` not supported
- [x] `kinds/fork.ts` — fork kind seeded with a copy of the parent conversation
- [x] Background subagents by default, concurrent runs, `SendMessage` steer/resume, agent tab bar in the UI
- [ ] `kinds/statuslineSetup.ts`
- [ ] POSIX `flock`-based coordination for multi-subagent runs
- [ ] Permission override rule: subagent mode applies unless parent is in `bypassPermissions`/`acceptEdits`/`auto`
- [ ] Recursion: allow up to depth 2 with an explicit budget
- [ ] Anti-skipping prompt baked into the Verification kind (already shipped Phase 3):
  > "You will feel the urge to skip checks. … Run it."
