# Ye roadmap

The working plan, in order. Each phase is an epic in Tola (project YE), with its tasks as children; the board is the source of truth for status, this file for order and intent. Update both when the plan changes.

## Phase 1 — Close out the file-tool work (YE-204)

The Read/Edit/Write/Glob/Grep round of 2026-12-19/20 is shipped (YE-199, YE-203 done). What remains is a review.

- YE-201 Review the 2026-12-19 tool changes against Claude Code's source for overfitting.

## Phase 2 — Reliability (YE-205)

Things that break sessions or waste whole turns.

- YE-211 Subagent view stacks a copy of the live tool line per stream retry (the stall itself was fixed in v6.9.0).
- YE-164 Shell timeouts move the command to the background, plus a wait tool.
- YE-165 Non-interactive environment for shell commands.
- YE-163 Cache-safe instruction updates: never rewrite the system prompt mid-session.

## Phase 3 — Configuration: global, project and local layers (YE-206)

Central config stays in `~/.ye/config.json`; a project can commit `.ye/config.json` and keep `.ye/config.local.json` gitignored. Layers merge key by key: global → project → local → CLI flags. A cloned repo must not be able to run commands just by existing, so keys that run things need approval per project.

- YE-212 Project config layered over the global config.
- YE-213 Trust rule: what a cloned repo's config may set without approval.
- YE-214 `/config` shows each value's layer and saves to the layer you choose.
- YE-215 `saveConfig` keeps hand-written keys.

## Phase 4 — User control (YE-207)

- YE-141 Esc twice to interrupt; an early interrupt hands the message back.
- YE-143 Reject a permission with a reason the model reads.
- YE-140 Revert with a receipt: prompt back in the input, per-file summary, redo.
- YE-142 Steer or queue: choose whether a message joins the running chain or waits.
- YE-171 Narrower "always allow" rules for shell commands.

## Phase 5 — Cost and context (YE-208)

- YE-216 Subagents can run on a smaller model (Task `model` / tier).
- YE-152 Subagent rows with model and live cost, and a finish notice.
- YE-153 Cache hit rate in the status bar, with a cache-bust warning.
- YE-169 Pre-written compaction summary, swapped in when due.
- YE-170 Compaction summary template with running work listed.

## Phase 6 — Transcript polish (YE-209)

- YE-150 Live retry countdown.
- YE-149 Shell output shows its last lines; ctrl+b to background a slow command.
- YE-148 Thought titles.
- YE-147 Paste chips for long pastes.
- YE-151 Compaction as a divider with a foldable summary.
- YE-144 AskUserQuestion: number keys, a "type your own answer" row, review tab.
- YE-146 Find in session.
- YE-145 Timeline: jump through your messages, fork from one.
- YE-156 @ picker: frecency ranking and line ranges.
- YE-155 Split diffs on wide terminals and LSP errors under an edit.
- YE-154 `/diff` as a real viewer.

## Phase 7 — Later (YE-210)

- YE-175 Code Mode.
- YE-174 Daily memory consolidation.
- YE-173 Secrets: masked input and redaction from tool output.
- YE-162 Math and Mermaid in replies.
- YE-161 `/stats`.
- YE-160 Exit prints how to continue the session.
- YE-159 Desktop notifications only while the terminal is in the background.
- YE-158 Themes with live preview.
- YE-157 Leader key with a which-key panel.

## Working rules

- Work through the phases in order; within a phase, highest priority first.
- Test without stealing focus: unit tests, `renderFrame` / fake-TTY frames, `ye -p` headless runs, headless browsers. No windows opened in front of the user.
- Each task: implement, `bun run check`, commit, comment on the Tola task with what changed and how it was tested, move it to Done.
