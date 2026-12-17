# UI ideas

Notes from looking at OpenCode's TUI (2026-12-17). Ideas, not decisions.

## Shipped in 5.0.0

- **Surfaces instead of borders.** Ye asks the terminal for its background (OSC 11) and derives `surface`, `surfaceRaised` and `selection` from it, lighter on dark themes and darker on light ones. Truecolor only; elsewhere a panel is its accent bar alone. No `borderStyle` box is left in `src/components/`.
- **Input and sent messages are one panel style** (`Panel` in `panel.tsx`): fill plus a `▎` bar on the left, padding all round. The bar carries the input's state: accent, warning for `!`, muted when disabled.
- **Prompts are raised panels**: permissions, AskUserQuestion, pickers, `/config`, the key prompt.
- **Selected rows are a tinted strip** (`SelectRow`) in pickers, questions, `/config`, recents and the agent list, with a `›` fallback where no tint can be drawn.
- **Key hints are chips** (`KeyHints`).
- **One left edge.** Replies hang at column 2 with the `●` in the gutter, where panel text and tool lines start.
- **A footer under the reply that ends a chain**: `Opus 5.5 · 12s`.
- **Tables without a grid**: bold header on a tinted strip, striped body rows, columns set apart by space.
- **Ink 8 + React 19** underneath, which is what made `Box` backgrounds possible.

## Still open

- **Fewer glyphs.** A symbol leads almost every line: `●`, `✻`, `✓`, `⊘`, `↻`, `·`. Hierarchy could come from weight and dimness instead, keeping only the glyphs that carry meaning (failure, denial, the spinner).
- **Floating modals.** A raised panel centred over the transcript, which is drawn dim behind it, instead of prompts stacking into the bottom slot.
- **More markdown.** Bullets, headings and fenced code still print raw. Rendering them (dim dash bullets, bold headings, code on `surface`) would let the system prompt drop most of its formatting rules.
- **Speed in the footer.** OpenCode shows tok/s; Ye has usage at `turn.end` and could add it.
- **Attachment chips.** `[Image #1]` and `@file` drawn as a tinted label, not as text.
- **Quieter status bar.** Location left, figures right, everything dim. The current one fits narrow windows well, so this is about look, not layout.
- **Clicks** and **tabs** (below).

Considered and dropped: mode and model inside the input box (the status bar's short forms already handle narrow windows), collapsing all work into one `+ 9 tools` line (it would hide Edit diffs and failures the run rules keep visible on purpose), and the right sidebar (everything in it is shown elsewhere).

## Clickable elements

OpenCode lets you click:

- **A tool call** to show its output. Ye has Ctrl+O, but that is global. Per item is better: open the one result you care about without expanding the whole transcript. Keep Ctrl+O as the expand-everything switch.
- **Your own message** to open a modal: rewind to it, or fork from it. Maps onto `/rewind` (restore to a prompt) and the `fork` subagent kind. A user-driven fork is new work, since forking is model-facing only today.
- **A tab** to switch to it.

## Tabs

Ye's agent list (main + running and recently finished agents) is already a set of conversations switched by repainting the pane. Drawn as tabs at the top it becomes OpenCode's tab bar. Open sessions could become tabs too. Mostly worth it together with clicks.

## How clicks would work in Ye

Ye is fullscreen (`src/ui/screen.ts`): alternate screen plus mouse reporting (`?1000h` + `?1006h`), so the terminal already sends clicks. Today `consumeMouse` forwards only wheel events and its regex throws away column and row.

1. **Keep the position.** Capture column and row from SGR press events and hand them to click listeners, the way wheel notches go to `onWheel`.
2. **Hit-test rows to items.** `transcriptWindow.ts` decides which rows of which units are visible at the current scroll offset, but its heights are estimates that may be a row off: fine for scrolling, wrong for a click. Measure the drawn units instead (Ink 8's `measureElement` / `useBoxMetrics`), or hit only header rows, where an off-by-one matters least. The status bar, input and agent rows have fixed positions in `Screen`.
3. **Act on the hit.** Toggle that one tool call's expanded state, open the message modal, or switch tab.

Caveat: with mouse reporting on, text selection needs Shift held in most terminals. Clicks that do things make that more noticeable; a one-time `shift+drag to select` in the home screen's tip line would cover it.
