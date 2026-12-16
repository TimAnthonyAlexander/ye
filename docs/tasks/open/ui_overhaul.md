# UI overhaul: round 1

The items Tim picked (2026-12-16) from the revised UI list: every ★ item plus F3, D4, D8, T3, T6, S4, S5, S6 and H4. Deferred items are listed at the end so they aren't lost. The research behind the list is summarised under each section; the sources are linked at the bottom.

## Order

Phases are ordered by dependency, not size. Phase 0 is two bugs that need nothing else. Phase 1 adds the theme and the clock every later phase uses. The Ink 8 upgrade was dropped from this round (see Deferred); its useful part, synchronized output, is F1-lite in phase 6. The plan is to do phases 0–5.

| Phase | Items | Why here |
|---|---|---|
| 0. Bugs | H1, H2 | Independent; visible on every launch |
| 1. Foundation | F2, A1 | Theme roles and the animation clock that phases 2–5 use |
| 2. Thinking animation | A2, A3 | Uses F2 colors and the A1 clock |
| 3. Transcript | T1, T2, T3, T6 | |
| 4. Edit diffs | D1, D2, D3, D8 | Uses F2 diff roles |
| 5. Statusline and header | S1–S6, H3, H4 | S1's width logic and H4's one-line header share code |
| 6. Last | F1-lite, F3, D4 | Moved to the end of the priority list; not planned for this round |

Each phase ends with `bun run check` green and a manual look in a real terminal (dark and light background, 80 and 200+ columns, inside tmux).

---

## Phase 0: bugs

### H1. Session titles

**Cause (confirmed in code):** `src/storage/title.ts` sends the user's prompt as an ordinary user message under a short system prompt, so the title model sometimes *answers* it. Real titles from the home screen: "I'm Claude, an AI assistant made by Anthropic…" and "Hey there! Just to be clear about what I'm set up for here…". `sanitizeTitle` strips only control characters, quotes and a trailing period, so `Session title: **Greeting**` is stored verbatim.

**Fix:**
- **Prompt shape:** put the instruction and the prompt in one user message, with the prompt wrapped as data: `Title this request in 2–5 words. Reply with the title only.\n<request>…</request>`. Keep the system message too. On dario the system prompt sits behind the passthrough marker blocks (see YE.md), so the user message must carry the instruction on its own.
- **Cleaning** in `sanitizeTitle`:
  - Strip a leading `title:` / `session title:` (any case).
  - Strip markdown emphasis (`**`, `__`, `*`, `` ` ``) and a leading `#`.
  - Take the first line only.
- **Reject anything that reads like a reply:** more than 8 words, a `?` or `!`, or a start such as "I", "I'm", "Hey", "Hi", "Sure", "Hello", "As an". On rejection, use the fallback.
- **Fallback:** the first 6 words of the user's prompt, sentence case, cut at a word boundary. Today's fallback is the first-message preview in the picker, which shows the *assistant's* first reply (the "Hey there! What are you working on?" row). Check which field the home list reads, and make it read the user's first prompt.
- **Existing sessions:** apply the same cleaning when the home list *reads* a title, so old `**Greeting**` titles display cleaned without rewriting the JSONL.
- **Tests:** table tests for the cleaner (prefix, markdown, reply-like, empty) and the fallback.

### H2. Recent list columns

**Cause (confirmed):** `src/components/home.tsx:183-190` renders each row as three sibling `<Text>` elements with no widths, so Ink's flexbox shrinks the date and time when the title is long. That produces "15:4I'm Claude" and "today / 02:34" on two lines.

**Fix:**
- Fixed-width, non-shrinking boxes for the marker and the date and time (`flexShrink={0}`, width = the longest stamp `formatRelativeTime` can produce, e.g. `08/27 15:43`).
- The title in a `flexGrow` box with `wrap="truncate-end"`.
- Test the layout with ink-testing-library at a narrow width, asserting one line per row.

---

## Phase 1: foundation

### F2. One theme file

- `src/ui/theme.ts` (or `components/theme.ts`) with **named roles**, not colors:
  - `accent`, `accentDim`, `success`, `warning`, `danger`, `muted`, `text`
  - `diffAddBg`, `diffDelBg`, `diffAddWord`, `diffDelWord`
  - `modeNormal`, `modeAuto`, `modePlan`
  - `shimmerBase`, `shimmerPeak`
- Two palettes per role, truecolor hex and a 16-color name. Pick by color capability: `COLORTERM=truecolor|24bit` → hex, else names.
- `NO_COLOR` (any non-empty value) → no color at all; bold and dim stay.
- Replace the string literals across `src/components/` (19 files carry a `color=`). `usageColor` in `statusBar.tsx` becomes theme-based.
- Out of scope this round: no light-theme detection and no `/theme` command, but the role split must make a light palette a one-file addition.

### A1. One animation clock

- Today 9 `setInterval`s across `app.tsx`, `toolCall.tsx`, `thinking.tsx` and `thinkingBlock.tsx`. The glyph (120ms), the wave (110ms) and the elapsed time (250ms) each trigger their own render and drift against each other.
- Replace them with one clock (`src/ui/clock.ts`: a tiny store plus a `useAnimationTime()` hook) that ticks only while at least one subscriber is mounted and stops otherwise.
- Every animation derives its frame from **elapsed time**, not a tick counter: `frame = floor(elapsedMs / frameMs) % n`. A busy event loop then skips frames instead of slowing the motion.
- **Rate:** measure first. Time a render of the thinking row plus the status bar at 30, 20 and 12 fps with a long transcript committed, and pick the highest that keeps a frame under about a third of its budget. The research range is 10–12 fps for spinners and about 20 fps for a shimmer; With Ink 5 there is no built-in cap, so the clock rate is the cap.

---

## Phase 2: thinking animation (`thinking.tsx`, `spinner.ts`, `toolCall.tsx`)

### A2. A breathing glyph

- Today `✻ ✦ ✧ ✶ ✷ ✸` runs forward only, snapping from `✸` back to `✻` each loop. It also mixes thin 4-point and heavy 6–8-point stars, and the hollow `✧` reads as a blink.
- New cycle: grow evenly, then shrink back (ping-pong), for example `· ✢ ✳ ✶ ✻` forward then back, but **without** `·` and `✽`, the only two East-Asian-Ambiguous glyphs in this family; everything else here is Neutral, i.e. one column. Candidate: `✢ ✣ ✤ ✳ ✶ ✻ ✶ ✳ ✤ ✣`. Choose by eye in two fonts (SF Mono / JetBrains Mono), and check every glyph with `wcwidth` in a test.
- The same frames serve `Thinking` and the running-tool spinner, as now (`spinner.ts` stays the single source).

### A3. A smooth shimmer

- Today there are three hard steps (head bold `magentaBright`, ±1 `magenta`, the rest dim) bouncing left and right.
- Truecolor: a gradient band about 3 cells wide each side, interpolating `shimmerBase` → `shimmerPeak` → `shimmerBase` by distance, with a cosine falloff. 16-color: keep today's three steps.
- Direction stays a matter of taste. Keep the ping-pong and the current per-character speed unless Tim says otherwise (A4 and A5 were deferred).
- Render the verb as a few runs of equal color instead of one `<Text>` per character where possible, to cut the work per frame.

---

## Phase 3: transcript

### T1. Thinking lines

- Never render `✻ Thought for 0s` (`thinkingBlock.tsx:79`). Under 1s there's nothing to show.
- A short think (under 10s, configurable) followed by a tool call folds into that tool's line as a dim suffix: `✓ Read · index.html · 5s thought`. A longer think, or one followed by text, keeps its own collapsed line.
- Ctrl+O (verbose) still shows every thinking block in full.

### T2. Tool lines carry their argument and result size

- **Main argument, per tool** (one table, in `toolCall.tsx` or a new `toolSummary.ts`):

  | Tool | Shown |
  |---|---|
  | WebSearch | query, quoted |
  | WebFetch | host + path, cut in the middle |
  | Bash | the command, first line |
  | Read, Edit, Write | path |
  | Grep | pattern + path |
  | Glob | pattern |
  | Task | kind + description |
  | Monitor | condition |

  The screenshot showed bare `✓ WebSearch` and `✓ WebFetch`.
- **Result size**, dim, after it, taken from the tool result:

  | Tool | Shown |
  |---|---|
  | Read | `412 lines` |
  | Grep | `23 hits · 9 files` |
  | Glob | `14 files` |
  | WebSearch | `8 results · duckduckgo` (the engine line the browser change added) |
  | WebFetch | `12 KB` |
  | Bash | `exit 1` only when non-zero, in `danger` |

- Cut to the terminal width, keeping the tool name and the size; the argument is what gets cut.

### T3. Vertical spacing

- Blank lines only around the model's text. Consecutive tool calls, and a tool call followed by its collapsed thinking, get none.
- Check against Read/Glob/Grep grouping and `<Static>` commits: margins live in `chat.tsx` / `message.tsx`.

### T6. Errors and their kinds

- **Collapsed:** one line, `✗ <first line of the error, clipped to width> · ctrl+o`. Today an error renders clipped at 200 chars and wraps over several lines.
- **Distinct symbols and colors:**
  - `✗` (danger): the tool failed.
  - `⊘` (warning): denied by permission or by `denyInsteadOfPrompting`.
  - `⊗` (warning): blocked by a hook, including `onFailure: block`. Not `⛔`, which is East-Asian Wide (two columns).
- This needs the denial and block reason to reach the UI as a kind, not just as text. Check what `executeToolCalls` already emits.

---

## Phase 4: edit diffs (`editDiff.ts`, the Edit/Write renderer)

### D1. Highlighting the changed words

- Pair each run of `del` lines with the following run of `add` lines (equal counts pair one to one; unequal runs pair by best similarity, and unpaired lines stay whole-line).
- For each pair, tokenise (identifiers, numbers, whitespace runs, single punctuation), take the LCS over the tokens, and mark the differing tokens.
- Mark only when the pair is similar enough (e.g. at least 40% of tokens shared); otherwise fall back to whole-line, as delta does, so a rewritten line isn't confetti.
- `DiffSegment` gains optional `spans: { text, changed }[]`.
- Pure functions, table-tested.

### D2. Background tints

- **Truecolor:** a dim background on `add` and `del` lines (`diffAddBg` / `diffDelBg`), with a stronger background on the changed words (`diffAddWord` / `diffDelWord`). The text keeps its normal foreground, so code stays readable.
- **16-color:** today's green and red foreground, with the changed words in bold or underline.
- The background must span the full line width to read as a block; pad within the available width.

### D3. Summary in the header

- `✓ Edit · src/app.tsx  +5 −2`, counted from the full diff, not the truncated one. The same for Write over an existing file.

### D8. Cap long diffs

- Today `DEFAULT_MAX_LINES = 20` already truncates. Make the cut explicit: `… 34 more lines · ctrl+o`, and show the full diff in verbose (Ctrl+O), respecting the 100-line / 4000-char verbose caps from `toolResult.ts`.

---

## Phase 5: statusline and header

Today the bar is three stacked lines on the left (`~/ye`; `0% | all-time ↑28M ↓2.7M ↻505M $25.46`; `AUTO · plan 5h 1% 7d 99% pace +2%`), plus `✦ dario | Opus 5.5` on the right. The right part disappears entirely in a narrow window.

### S1. Shorten parts before dropping them; never drop the model

- Model the bar as **parts with priorities and short forms**, laid out by a pure function `layoutStatus(parts, width)` (table-testable without Ink).

  | Part | Full | Short | Priority |
  |---|---|---|---|
  | mode | `AUTO` | `A` | must |
  | model | `Opus 5.5 · dario` | `O5.5` | must |
  | context | `ctx ▓▓░░ 12%` | `12%` | high |
  | plan | `plan 5h 1% · 7d 99% ↺3h` | `7d 99%` | medium |
  | cost | `$0.09` / `≈$0.09 API` | dropped | low |
  | branch | `main ●` | `●` | low |
  | cwd | `~/ye` | dropped | lowest |

- Fill from highest priority; when something doesn't fit, use short forms from the lowest priority upward, then drop from the lowest. Model and mode never drop.
- Two lines are fine when the width allows (S9 deferred: fixed at two lines for now if one doesn't fit).

### S2. Plan usage with its reset time

- `plan 5h 1% · 7d 99% ↺3h`, from the fields `dario/usage.ts` already parses (`resetAt`).
- **Color:** high usage alone is not alarming when the window is about to reset. Use `warning` only when usage is at least 80% *and* the reset is more than 24h away (or more than 2h away for 5h), and `danger` at 95% or more with the same condition. The 99% on 2026-12-16 was the end of the week, correctly reported.
- Still labelled as dario's reading (`plan`), never computed by Ye.

### S3. A labelled context bar

- `ctx ▓▓░░░░ 12%`: a 6-cell bar plus the percentage, against the compaction trigger, as `/context` reports it. Use the theme's green, yellow, orange and red for the same thresholds `usageColor` uses.

### S4. Drop the all-time totals

- Remove `all-time ↑28M ↓2.7M ↻505M $25.46` from the bar; `/usage` has them. This session's tokens go too; only this session's cost stays (S5).

### S5. Cost on subscriptions

- On `dario` and `dario-openai` (no per-token billing), show the session cost as `≈$0.09 API`, or hide it, behind a config switch `ui.showApiEquivalentCost` (default: shown, labelled). On metered providers, plain `$0.09`.

### S6. Git branch and a changes dot

- Branch name plus `●` when the tree has changes. Reuse the `git status --porcelain` result `gitStatus.ts` already collects each turn; don't spawn git on a timer. Add `git rev-parse --abbrev-ref HEAD` to the same turn-start call, or read `.git/HEAD`.
- Detached HEAD: short SHA. Not a repo: hide the part.

### H3. A compact home header

- Replace the centered full-screen box with a left-aligned block:
  - The three-row logo with version, provider, model and folder beside it.
  - The Recent list (H2-fixed) below.
  - One tip line.
  - The key hints.
- Keep `HomeBanner`'s logo; drop the box border. Stays within the terminal height at 24 rows.

### H4. One-line header after the first prompt

- Once a conversation starts, replace the big logo (`chatBanner.tsx`) with one dim line: `YE v3.9.0 · dario · Opus 5.5 · ~/ye`. That frees about 5 lines, and gives the model name a home on narrow screens.

---

## Phase 6: last

### F1-lite. Synchronized output on Ink 5

The Ink 8 + React 19 upgrade is dropped from this round: almost nothing here needs it, and its input changes put `patch-stdin.ts` at risk. The one thing it bought that matters is synchronized output (DEC mode 2026): the terminal paints a frame only once it is complete, so nothing tears, especially in tmux. Claude Code had exactly this flicker bug.

- Pass `render()` a thin wrapper around `process.stdout` (`src/ui/syncOutput.ts`, next to `patch-stdin.ts`).
- Writes arriving in the same tick are merged into one frame and sent as `\x1b[?2026h` + frame + `\x1b[?2026l`, using escapes in source per the hygiene rule. Terminals that don't know the mode ignore it.
- Only when stdout is a TTY; piped and headless output is untouched (`cli/write.ts` stays the path for `-p`).
- The clear-and-repaint path (resize, Ctrl+O, entering a subagent transcript) must land inside one synchronized frame.
- **Tests:** merging, markers present only on a TTY, writes after a flush starting a new frame.
- **Manual check:** stream a long answer in tmux and in Ghostty or iTerm, and resize mid-stream.

### F3. Reduced motion

- Reduced motion is on when `NO_MOTION`, `REDUCE_MOTION` or `YE_REDUCE_MOTION` is set to anything, when `TERM=dumb`, or when a new `ui.reduceMotion` config is true (add it to types, `validate.ts` and the `/config` registry).
- Under reduced motion: static glyph (`✻`), no shimmer, no flashes. Elapsed-time counters still update, because they carry information, not motion.

### D4. Markers stay

- Keep the `+` / `−` gutter markers in every mode, so the diff reads with `NO_COLOR` or for colorblind users.

---

## Deferred (round 2)

| Area | Items |
|---|---|
| Animations | A4 glyph joins the wave, A5 fixed sweep time (taste); A8 tool status flash; A9 thinking fade-in |
| Edit diffs | D5 line numbers and chunk markers; D6 wrap with `↳`; D7 new-file collapse; D9 strings/comments coloring; D10 merging same-file edits (rejected: hides their order) |
| Transcript | T4 answer width; T5 tables and code blocks; T7 OSC 8 links; T8 mode-colored input border and placeholder; T9 bell |
| Statusline | S7 chips; S8 color only for state; S9 one or two lines by width; S10 custom command |
| Renderer | F1 Ink 5 → 8 + React 19 (synchronized output built in, `maxFps`, incremental rendering): its own task; risky for `patch-stdin.ts`, `input.tsx` and the `build.ts` devtools stub |
| Header | H5 continue-last-session; H6 project, turns and model in recents; H7 startup loads; H8 what's new; H9 logo draw-in; H10 tip rotation |

## Constraints

- No new runtime dependency, and no Ink or React upgrade this round. Diffing, tokenising and color math are hand-rolled.
- No raw control bytes in source (`sourceHygiene.test.ts`); escapes only.
- Every layout decision that can be a pure function is one, and is tested without Ink.
- No paid API calls in tests or verification.
- Work on `main`; no feature branches.

## Sources

- [Synchronized output spec (DEC 2026)](https://github.com/contour-terminal/vt-extensions/blob/master/synchronized-output.md)
- [Claude Code issue #37283: tmux flicker, missing DEC 2026](https://claudeissues.com/issue/37283-bug-tui-flickers-cursor-jumps-in-tmux-during-streaming-output-missing-decset-202)
- [Ink 8.0 type definitions](https://unpkg.com/browse/ink@8.0.0/build/ink.d.ts)
- [Ink 7.1.1 render options](https://app.unpkg.com/ink@7.1.1/files/build/render.d.ts)
- [Monospace Design TUI: motion](https://coreyt.github.io/monospace-design-tui/standard/motion/)
- [Textualize: 7 things learned building a TUI framework](https://www.textualize.io/blog/7-things-ive-learned-building-a-modern-tui-framework)
- [Reverse engineering Claude's spinner](https://medium.com/@kyletmartinez/reverse-engineering-claudes-ascii-spinner-animation-eec2804626e0)
- [delta](https://github.com/dandavison/delta)
- [go-delta](https://github.com/amterp/go-delta)
- [Unicode East Asian Width 18.0](https://www.unicode.org/Public/UCD/latest/ucd/EastAsianWidth.txt)
