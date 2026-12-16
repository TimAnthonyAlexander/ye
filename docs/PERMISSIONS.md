# Ye — Permissions

Permissions decide whether to run a tool the model asked for. v1 ships with **three modes** (AUTO / NORMAL / PLAN), deny-first rule evaluation, and a single denial-message contract. The full Claude Code design (7 modes, ML auto-classifier, 7 safety layers, hooks) is the eventual target — the v1 code structure leaves seams for it without rewriting.

## v1 modes

| Mode | Behavior |
|------|----------|
| `AUTO` | Auto-allows non-Bash tools. Bash commands run through a deterministic risk heuristic — destructive patterns (rm -rf, git push --force, curl|sh, etc.) elevate to a prompt with the matched reason shown. Configurable via `permissions.heuristicGating` (default on). Non-Bash state-modifying tools still auto-allow. |
| `NORMAL` | Default. State-modifying tools fire a y/n prompt. Read-only tools (`readOnlyHint: true`) auto-allow. |
| `PLAN` | Read-only mode for proposing plans. Read, Glob, Grep, and `ExitPlanMode` are allowed. **Every other tool is denied with a specific message** (see Denial-message contract). The model cannot escape PLAN mode by chat text — it must call `ExitPlanMode` with a proposed plan, which triggers a y/n prompt to flip mode. |

Default mode (`NORMAL`) is set in `src/config/defaults.ts`. Override per-session via `--mode <NAME>`. In-session via Shift+Tab.

## PLAN mode

PLAN exists to make planning the default workflow for non-trivial work, without trusting the model to "just plan first" via prose. The mode itself is the constraint.

- **Allowed tools:** Read, Glob, Grep, AskUserQuestion, WebFetch, WebSearch, ExitPlanMode, Skill. (Skill is metadata-load and read-only — invoking a skill in PLAN is fine; the skill body still has to obey PLAN constraints when it tells the model to call other tools.)
- **Denied tools:** Everything else — Edit, Write, Bash, TodoWrite, SaveMemory, Task, EnterPlanMode, and anything else state-modifying.
- **Denial message** (constant; from `src/permissions/messages.ts`):
  > Tool blocked: PLAN mode allows Read, Glob, Grep, AskUserQuestion, WebFetch, WebSearch, ExitPlanMode only. Either call ExitPlanMode with a proposed plan, or stop and ask the user to switch modes via Shift+Tab.

  (The constant lags the allow-list by one entry — Skill was added later and the message wasn't updated. Cosmetic; the model still receives the `kind: "deny"` correctly.)
- **ExitPlanMode flow:** the tool writes the proposed plan to `getProjectPlansDir(projectId)/<word>-<word>.md` and then fires a permission prompt asking the user to accept the plan and flip to NORMAL (or AUTO). On accept: mode flips, the loop continues with the new mode. On deny: mode stays PLAN, the plan file remains on disk (orphan plans are intentional; they persist for later reuse).
- **Loop guard.** The pipeline tracks consecutive denials of the same tool in PLAN mode. **Two in a row → terminate the turn** with a stop reason of `plan_loop_guard` and a message asking the user to switch modes. (Without this, a model that doesn't take the denial message seriously will spin trying to call Edit until max turns.)

## When nobody can answer a prompt

A would-prompt decision becomes a deny in `executeToolCalls` when no human can answer: in a subagent, in a headless (`-p`) run, or anywhere with `permissions.denyInsteadOfPrompting: true` (default false, also in `/config`). The tool result says the call was denied without asking and why (`promptUnavailableDenial` in `messages.ts`), so the model does not read it as the user refusing — which is what the old `respond("deny")` in the subagent isolate and the headless pump produced (`User denied this action.`).

## NORMAL mode prompt options

When NORMAL prompts on a state-modifying tool, the UI offers three choices:

- **Allow once** — this call only.
- **Allow for the session** — appends a session-scoped allow rule (in memory; not written to disk).
- **Deny** — returns a `ToolResult` with `error: "user denied"`. The loop continues; the model sees the denial and decides what to do.

No "always allow" written to disk in v1. Session-scoped allow rules die with the process. (Layer 6 from the Claude Code design — non-restoration on resume — is automatic in v1 for the same reason: there's nothing to restore.)

## AUTO mode

Non-Bash tools auto-allow without prompts. Bash commands pass through a deterministic risk classifier in `src/permissions/heuristics.ts` before executing: patterns matching destructive operations (rm -rf, git push --force, curl|sh, DROP TABLE, fork bombs, chmod 777, etc.) elevate to a y/n prompt showing the matched reason. The heuristic is a safety floor — it only tightens, never loosens. An explicit allow rule in `permissions.rules` still takes precedence.

Disable by setting `"permissions": { "heuristicGating": false }` in `~/.ye/config.json`. With heuristics off, AUTO reverts to the pre-heuristic behavior: all calls auto-allow, no prompts (including Bash).

## Mode switching

Two paths into and out of any mode:

1. **Shift+Tab.** Always available, in any mode, in the Ink UI. Cycles `NORMAL → AUTO → PLAN → NORMAL`. The keybind lives in `src/ui/keybinds.ts` (single source). No keybind logic scattered across components.
2. **`ExitPlanMode` tool.** PLAN mode-specific. Model-initiated request to flip to NORMAL (with a proposed plan attached). User accepts/denies via the standard y/n prompt.

Phase 2 adds **`EnterPlanMode`** as the symmetric model-initiated path *into* PLAN mode (the user already has Shift+Tab from v1 — `EnterPlanMode` is the model's equivalent).

## v1 rule format

```ts
type Rule = {
  effect: "allow" | "deny";
  tool: string;            // exact tool name, e.g. "Bash"
  pattern?: string;        // tool-specific, e.g. "Bash(rm:*)"
};
```

Rules live in `~/.ye/config.json` under `permissions.rules`. Pattern syntax is a minimal glob — documented in this doc, parsed in `rules.ts`, **invented nowhere else**:

- `Tool` — matches any call to `Tool` (no pattern) → blanket rule.
- `Tool(prefix:*)` — matches tool calls whose first argument string starts with `prefix:`.

Richer matching is Phase 2.

## Evaluation order

1. **Mode-based pre-filter** — in PLAN mode, only the allowed-tools list reaches the model in step 6 of the pipeline. (Other modes don't pre-filter on mode.)
2. **Blanket-deny pre-filter** — any tool with a blanket deny is removed from the tool pool before the model sees it.
3. **Pattern denies** — for each tool call, walk deny rules with patterns. First match wins → blocked.
4. **Pattern allows** — walk allow rules with patterns. First match wins → granted.
5. **Mode default** — NORMAL: prompt for state-modifying tools, auto-allow for read-only; AUTO: granted; PLAN: deny with the constant message *unless* the tool is in PLAN's allow-list.
6. **Heuristic gate** — safety floor that runs after rules and mode defaults. Applies to Bash calls only. If the mode default was `allow` and `heuristicGating` is on (default), the Bash command is classified against deterministic risk patterns (rm -rf, git push --force, curl|sh, DROP TABLE, etc.). A match elevates to `prompt` with the matched reason shown. Non-Bash tools skip this step. Explicit user allow rules (step 4) still take precedence — heuristics only tighten, never loosen.

Deny always overrides allow. Strictest wins.

## Denial-message contract

A single `src/permissions/messages.ts` file owns all denial messages. Imported, not inlined. Two message kinds in v1:

- **User denial:** "User denied this action."
- **PLAN-mode block:** the constant text quoted under PLAN mode above.

Both are stable strings — the model can be relied on to pattern-match on them across turns. Adding a new denial reason adds a new constant; never inline a denial string anywhere else.

## Future-proofing for full mode set (Phase 5)

The permission handler is a single function `decide(toolCall, ctx) → Decision`. v1's implementation has three branches (`AUTO`, `NORMAL`, `PLAN`). Phase 5 adds **four** more branches (`acceptEdits`, `dontAsk`, `bypassPermissions`, `bubble`) — same function signature, no caller changes. Total: 7 modes.

The auto-mode ML classifier (Claude Code's `yoloClassifier.ts`) is a separate file behind a feature flag; v1 does not include it.

The 7 safety layers are mostly orthogonal — each is a middleware step. v1 ships 5 of the 7 plus the heuristic gate (a new 8th):
1. Tool pre-filtering (mode-based + blanket-deny) ✓
2. Deny-first rule eval ✓
3. Permission mode constraints ✓
4. Deterministic Bash heuristic gate ✓ (shipped — not in the original Claude Code design; Ye-native)
5. Auto-mode ML classifier (Phase 5)
6. Shell sandboxing (Phase 5)
7. Non-restoration on resume — automatic in v1 (no resume yet); becomes a real layer in Phase 4
8. Hook-based interception ✓ (shipped)

## Files

```
src/permissions/
├── index.ts            # public API: decide()
├── modes.ts            # per-mode default behavior (AUTO / NORMAL / PLAN)
├── rules.ts            # rule eval (deny-first, pattern matching)
├── heuristics.ts       # deterministic Bash risk classifier (AUTO safety floor)
├── messages.ts         # denial-message constants — single source of truth
├── prompt.ts           # prompt event payload + decision response shape
└── types.ts            # Decision, Rule, Mode
```

## Decisions made

- **Three modes in v1, not two.** PLAN is the meaningful new mode and it earns its place by enforcing read-only via *constraint*, not by trusting the model to behave.
- **Denial messages are constants in `messages.ts`.** No inlined strings. The PLAN-mode denial message is specific enough that the model can recover (call ExitPlanMode or stop and ask the user).
- **Loop guard on consecutive same-tool PLAN denials.** Two strikes → terminate the turn. Without this, max-turns is the only backstop; that's too late.
- **`ExitPlanMode` writes before it prompts.** Plan files persist by design — orphan plans on denial are a feature, not a bug. (See TOOLS.md for the full reasoning.)
- **Permissions are not restored on resume** (Phase 4). Re-prompt always.
- **`decide()` is the single decision function.** No mode logic anywhere else.
- **Heuristic gate is a safety floor, not a permission layer.** It only tightens (allow → prompt), never loosens. Runs after user-defined rules so explicit allows always win. Deterministic regex classification — no LLM, no I/O.
- **Rule pattern syntax is documented in one place** — this doc — and parsed in `rules.ts`. Patterns never get reinvented in tool implementations.

## Checklist

### Phase 1 — Three-mode permissions
- [x] `types.ts` — Mode (`"AUTO" | "NORMAL" | "PLAN"`), Rule, Decision (`allow` / `deny` / `prompt`), ToolCall (canonical shape)
- [x] `messages.ts` — denial-message constants (user-denied, PLAN-mode-blocked); no other file emits denial strings
- [x] `modes.ts` — AUTO + NORMAL + PLAN handlers; PLAN's allow-list (Read, Glob, Grep, AskUserQuestion, WebFetch, WebSearch, ExitPlanMode, Skill) is data, not branches
- [x] `rules.ts` — deny-first evaluator with v1 pattern matching (`Tool` and `Tool(prefix:*)`)
- [x] `index.ts` — `decide(toolCall, ctx)` entrypoint
- [x] `prompt.ts` — declares the prompt event payload + `respond(decision)` response shape; UI implements rendering
- [x] Pipeline step 7 wired to `decide()`
- [x] Pipeline step 6 (tool pool assembly) drops blanket-deny tools and (in PLAN mode) tools not on PLAN's allow-list before the model sees them
- [x] Read-only tools (`readOnlyHint: true`) auto-allow in `NORMAL` mode
- [x] CLI flag `--mode <AUTO|NORMAL|PLAN>` passes through to session settings
- [x] PLAN-mode denial returns the canonical message from `messages.ts`
- [x] Mode flip via `ExitPlanMode` tool: writes plan → prompts → on accept, mutates session mode; on deny, mode stays PLAN
- [x] Shift+Tab keybind in `src/ui/keybinds.ts` cycles NORMAL → AUTO → PLAN → NORMAL
- [x] Smoke test: a Bash call in NORMAL prompts; allow proceeds; deny returns the canonical user-denial result
- [x] Smoke test: an Edit call in PLAN returns the canonical PLAN-block message; a second consecutive Edit terminates the turn (loop guard — implemented in pipeline; this test exercises the contract)
- [ ] Smoke test: ExitPlanMode in PLAN, accept flow → mode is NORMAL afterwards; deny flow → mode is PLAN, plan file still on disk

### Phase 2 — Slash command + session-scoped allows + EnterPlanMode
- [x] `/mode [<name>]` slash command (NORMAL ↔ AUTO ↔ PLAN). Argless opens the interactive picker (filter-as-you-type, ↑↓, Enter, Esc) via `SlashCommandContext.pick`.
- [x] "Allow for session" appends an in-memory rule that lives until process exit
- [x] `EnterPlanMode` tool (model-initiated; symmetric to user's Shift+Tab into PLAN)

### Phase 4.5 — AUTO heuristics (shipped ahead of Phase 5 Bash sandbox)
- [x] `heuristics.ts` — deterministic regex classifier for destructive Bash commands (35+ patterns across filesystem destruction, git lossy ops, privilege escalation, permission changes, disk/device, network execution, obfuscated payloads, fork bombs, database destruction, container data loss, cloud/orchestration, shell config mutation)
- [x] Quote-stripping normalization so `echo "rm -rf x"` doesn't false-positive; raw-target patterns for payloads intentionally in quotes (SQL via -c, curl|sh, fork bombs, rc-file appends)
- [x] `HeuristicReason` in `types.ts` — `{ id, label }` surfaced in prompt UI so the user sees which pattern matched
- [x] Step 6 of evaluation order (`decide()`) — heuristic gate as post-mode-default safety floor
- [x] `DecideContext.heuristicGating` flag — defaults to `true` in config; set to `false` to disable
- [x] Config path: `permissions.heuristicGating` in `~/.ye/config.json` (default `true`)
- [x] Explicit user allow rules step 4 override heuristic prompts — heuristics only tighten
- [x] Non-Bash tools skip classification entirely
- [x] Unit tests: H14–H23 in `decide.test.ts` (16 test cases covering normalization, raw patterns, allow-rule precedence, heuristicGating: false, non-Bash skip, and 10+ pattern hits)

### Phase 5 — Full mode set + safety layers
- [ ] Add `acceptEdits`, `dontAsk`, `bypassPermissions`, `bubble` branches in `decide()` (4 more, total 7)
- [ ] Auto-classifier in a Phase-5 `auto` mode (separate LLM call; behind a feature flag)
- [x] Hook integration: PreToolUse hooks may return `permissionDecision` (block via exit 2)
- [ ] Bash sandboxing layer (filesystem / network) — deterministic heuristic gate shipped early (Phase 4.5 above); sandbox is orthogonal (kernel-level isolation, not pattern matching)
- [ ] Subagent permission override rule: subagent `permissionMode` applies UNLESS parent is in `bypassPermissions`/`acceptEdits`/the Phase-5 `auto` (explicit user decisions take precedence)
