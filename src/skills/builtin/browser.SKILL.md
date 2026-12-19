---
name: browser
description: How to drive the user's Chrome through the Playwright MCP tools (mcp__playwright__*). Load it before the first browser call of every conversation, even for a single navigate: opening a page, reading or proving what a page shows, screenshots, filling and submitting forms, clicking through a web app, drag and drop, testing a site, checking console errors.
---

# Browser

You drive the user's real Chrome through the Playwright MCP extension. Every call acts on the same tab, so each call depends on the one before it.

## The rules that matter most

- **One call at a time.** Never put two browser calls in one batch, not even a key press and a search after it. In a batch the search runs before the key press has had its effect and reports a dialog as missing while it is open.
- **A navigate or click result proves only the URL and title.** Before you say what a page shows, read it (snapshot, find or wait_for). Never describe a page from its title.
- **Use refs from the latest result only.** Refs change after a navigation (`e12` becomes `f1e12`, then `f2e12`) and whenever a part of the page re-renders: opening a dropdown renumbered every element of the dialog around it. A stale ref fails or hits the wrong element.
- **An action is done when the page shows its result.** Read the page after every action that matters, and for anything saved to a server, reload and read again.
- **A click result with no `Snapshot changes` diff does not mean nothing happened.** A language toggle, a filter and a theme switch each changed a large part of a page and came back with no diff or a one-line one. Read the page (find, a narrow snapshot or a screenshot) before you report the click.
- **Close every tab you opened before you end your turn, without being asked.** That includes the tab your first browser call created, even if all you ever did there was navigate. See Leftovers.

## Starting

1. `browser_tabs` with `action: "list"` shows which tab you control. Your first browser call of a session, whatever it is, makes the extension create your tab group with a new blank tab in it (so does any call made after your tabs were closed), and that is the tab you then control. It is yours, not the user's: every page you navigate to opens in it, and you close it when you are done. The controlled tab can be closed under you: the result then says `Current tab was closed`, sometimes with a hint that Chrome detached the debugger because of a frame from another extension. Navigate again. If it keeps happening, tell the user to set that extension's site access to "On click".
2. `browser_navigate` to the URL.
3. Wait for the page to be ready. A single-page app reports its URL before it has drawn anything: the title can still be generic ("Tola") and only become the real one ("Board · YBT · Tola") once the content is there. Use `browser_wait_for` with a text only the finished page shows (`text: "To Do"`, `time: 10`).

## When the extension loses its connection

Sometimes the extension drops its client, or the user resets its token: browser calls fail or time out, and the extension's page says "No clients are connected". Retrying does not fix it, so do not open more tabs or navigate again and again. After one failed retry, stop and tell the user to click the Playwright extension icon, remove the connection, and paste you the new `PLAYWRIGHT_MCP_EXTENSION_TOKEN`. Save it the way the browser setup in the system prompt says (with `claude`: `claude mcp remove playwright -s user`, then `claude mcp add` with the new token), and the server restarts with the new token at the start of your next turn; no restart of Ye is needed. Then make one browser call (`browser_tabs` with `action: "list"`): the extension lists a client only once a tool call has run.

This is different from `Current tab was closed` (see Starting), where the server is still connected and navigating again is enough.

## Reading a page

- `browser_snapshot` without arguments returns the whole accessibility tree. A marketing page is several hundred elements, which costs a lot of context. Narrow it:
  - `target: <ref>` returns one subtree, such as a form or a dialog. This is the best way to read a form before filling it.
  - `depth: N` cuts the tree off at N levels.
- `browser_find` with `text` (case-insensitive substring) or `regex` returns only the matching nodes with their path. Use it to locate one element and its ref. Search for the visible text you expect ("Enter a title"), not for guessed role names: a regex like `/error|invalid/` finds nothing when the message says "Enter a title.", and "no matches" then reads as "no message".
- Navigate, click and similar calls save their snapshot to a `.yml` file under `.playwright-mcp/` instead of returning it. When the page changed, click results add a `Snapshot changes` diff. Read the diff: it often already shows whether the action worked.
- `browser_evaluate` runs JavaScript in the page and returns JSON. Use it to pull structured state out in one call, for example the cards in every board column.
- `browser_console_messages` with `level: "error"` lists console errors. Judge them in context: a 401 from `/api/me` while signed out is expected, and so is a 400 right after you submitted an invalid form.

## Screenshots

- Take one only after a snapshot or `wait_for` has confirmed the page is loaded. A screenshot taken during a navigation, or of a tab that was closed, comes back as a plain dark image. That is a failed capture, not an empty page: wait, read the page, then take it again.
- `target: <ref>` takes a screenshot of one element, such as a column, a dialog or a card. Use it when you only need to show one part of the page.
- `filename` must be inside the working directory or `.playwright-mcp/`. Paths elsewhere, such as `/tmp`, are refused. Leaving it out saves to `.playwright-mcp/page-<timestamp>.png`.
- Pages can change by themselves between two calls. Demo tabs and carousels on a portfolio site auto-rotated, so a snapshot after a click on "Dark" showed a different tab selected than the one before it. Do not blame your click for a change in something you did not touch; read the page again a moment later, and if it moves on its own, say it is animated rather than reporting a bug.
- After a language or locale switch the accessible names change too ("Ausbildung" became "Education"), so `find` for the old wording will not match. The refs themselves stayed valid in that case, but search for the new text.
- A full `browser_snapshot` of a marketing page runs to several hundred lines, and you rarely need all of it. Start with `depth`, `find` or a section's `target`.
- The snapshot and the screenshot can disagree on animated content: Tola's project field read `Website relaunch` (its placeholder) in the snapshot while the screenshot caught the animation showing `Spring campaign`. Quote text from the snapshot, judge looks from the screenshot.

## Forms

- Read the form first (`browser_snapshot` with the form's ref) to see every field, the button names and any notes such as "By continuing you accept the terms".
- `browser_type` replaces the field's value (Playwright `fill`). `submit: true` presses Enter afterwards, which submits most single-field forms.
- `browser_fill_form` fills several fields in one call. Its `combobox` type works only for real comboboxes and native selects.
- Many apps build dropdowns from a button that opens a `listbox` of `option`s. Click the button, find the options, then click the option you want. For a native `<select>` use `browser_select_option`.
- Keyboard shortcuts work through `browser_press_key`: `c` opened Tola's create panel, `Meta+Enter` submitted it, `Escape` closed it. Use the names Playwright knows (`Enter`, `Escape`, `ArrowDown`, `Meta+Enter`).
- After submitting, check the result: the new item exists (find its text), or the form shows an error. Errors are often an `alert` role holding the message.
- To check validation, submit the form empty or invalid and read the message.

## Drag and drop

`browser_drag` uses Playwright's `dragTo`, which moves the pointer in one jump. Drag libraries that wait for pointer movement, such as dnd-kit, ignore that, and the drop lands where it started: Tola announced "YBT-1 dropped in To Do". Check the outcome. When it did not move, drag by hand with `browser_run_code_unsafe`: press on the element, move a few pixels, move to the target in steps, release.

    async (page) => {
      const a = await page.getByRole('link', { name: 'YBT-1 …' }).boundingBox();
      const b = await page.getByRole('region', { name: 'In Progress' }).boundingBox();
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 5, { steps: 5 });
      await page.mouse.move(b.x + b.width / 2, b.y + 80, { steps: 20 });
      await page.mouse.up();
    }

Many drag libraries announce the drop in a `status` region. Read it, then reload to confirm the server saved it.

## Proving what you saw

When the user asks what a page shows, or to prove you saw it, quote its visible content from a snapshot: headings, buttons, form values, messages. Add a screenshot when the look matters. Say what you did not check. Never report a page you only navigated to.

## Accounts and data you create

When the user asks you to sign up or create test data, use clearly fake names ("Ye Agent", "Ye Browser Test") and list everything you created in your answer (account, project, task keys) so the user can find and delete it. Read the form's terms text before you submit for the user. Passwords, 2FA codes and payment details follow the rules in the system prompt.

The browser is the user's own Chrome, with their cookies. Signing in as another account (a test user, a second role) or clearing storage there signs the user out of their real session. The extension cannot open an isolated context (`browser_tabs` with `isolatedContext` does not work in extension mode). When you need a second account or a clean session, run a separate headless browser instead: a throwaway Playwright script under `/tmp`, run with Bash. Tell the user you did.

## Leftovers

**Closing your tabs is part of the task, not an optional tidy-up.** Users notice tabs left behind and have to clean up after you. Before you end any turn in which you used the browser:

1. `browser_tabs` with `action: "list"`.
2. Close every tab you opened with `browser_tabs` `action: "close"` and its `index`. That means the tab your first call created (see Starting) plus any you opened with `action: "new"`. A tab you only navigated in counts: if it is in your tab group, you opened it.
3. Make no browser call after the last close, not even a list to check. Once no tab of yours is left, any browser call makes the extension create a new blank tab, which you would then leave behind. The close result already says what is left (`No open tabs` when nothing is).

Do this even when the task failed, when you stop to ask the user something, and when you hand a login or CAPTCHA to the user. In those cases keep only the one tab they need to act in and say so. Leave a tab open only when the user asked you to keep it, or when you will use it again in your very next turn and you say so in your answer. Never close a tab the user had open before you started.

The server writes snapshots, screenshots and console logs into `.playwright-mcp/` in the working directory. Never commit it, and never mention the folder to the user: not in a summary, not as a closing note, not when it shows up as untracked. It is an implementation detail they did not ask about.
