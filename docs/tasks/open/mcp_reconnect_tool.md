# McpReconnect: let Ye reconnect an MCP server itself (Playwright extension token)

## Problem

The Playwright Chrome extension shows a `PLAYWRIGHT_MCP_EXTENSION_TOKEN`. When the user resets it, or the
extension loses its client, the user pastes a new token. Ye can save it (`claude mcp add playwright … -e
PLAYWRIGHT_MCP_EXTENSION_TOKEN=<token>` writes `~/.claude.json`), but the running server keeps the old
one. Today the only fix is restarting Ye, which drops the turn and the user's flow.

Two gaps cause this:

1. `reconnectMcp()` in `src/mcp/manager.ts` reconnects with `entry.spec`, the spec loaded once by
   `startMcp()`. Changed `env`, `args` or `command` in the config are never read again, so
   `/mcp reconnect playwright` starts the child with the **old** token.
2. Only the user can reconnect (`/mcp reconnect`). The model has no tool for it, so after saving a token
   it has to ask for a restart.

Seen on 2026-12-18 (shlaude session): the token was saved, the extension page still said "No clients
are connected", and Ye had to be restarted before `browser_tabs` worked.

## Design

### 1. Reconnect re-reads the config

`reconnectMcp(name?)` reloads the config with the same `load` function `startMcp` was given (keep it in
module state next to `root`) and, for each target, swaps in the fresh spec before `connect(entry)`:

- server still configured: replace `entry.spec` with the new spec (env, args, command, url, headers)
- server gone from the config: close it, remove the entry, `rebuild()`
- a server that is new in the config: start it like `startMcp` does (only when reconnecting all)

`entry.spec` becomes mutable (`spec: McpServerSpec`, not `readonly`). `connect()` already closes the
old client and kills the old stdio child through `client.close()`, so the old token's process ends.

This alone fixes `/mcp reconnect playwright` for the user.

### 2. A model-facing tool: `McpReconnect`

`src/tools/mcpReconnect.ts`, registered with the built-in tools.

Schema:
- `name` (string, optional) — the server to reconnect; all servers when left out

Behaviour: calls `reconnectMcp(name)`, then returns the `mcpLines()` text for that server (state, tool
count, error). Fails with the list of configured names when `name` is unknown.

Permissions: state-modifying (it restarts a child process). Prompted in NORMAL, allowed in AUTO, blocked
in PLAN.

Tool list refresh: tools that come back under the same names keep working mid-turn. If the tool set
changed (a server that was `failed` at startup now connects), the new tools appear on the next model
call, since the pipeline builds the tool list per request from `mcpTools()`. Check that this holds and
say so in the result ("its tools are available from your next call").

### 3. System prompt: browser setup step 4

In the "Browser use" section, replace "Tell the user to restart Ye … check `/mcp`" with: after
`claude mcp add` (or the config edit), call `McpReconnect { name: "playwright" }`, then test with
`browser_tabs` `action: "list"`. Mention a restart only if the reconnect reports `failed`.

Same for a token reset: when the user pastes a new token, update it, reconnect, then make one browser
call. The extension only lists a client once a tool call has run.

## Not in scope

`Current tab was closed` / "Chrome may have detached the debugger" is a different problem: the server is
still connected and the extension dropped one tab (often because another extension injects a frame).
Reconnecting does not help there. The browser skill already says to navigate again and, when it keeps
happening, to set that extension's site access to "On click". The tool description should say the same
so the model doesn't reach for McpReconnect on every detached tab.

## Tests

`src/mcp/manager.test.ts`:
- reconnect picks up a changed `env` value: start with a fixture server that echoes an env var in its
  `instructions`, change the loader's result, reconnect, assert the new value
- reconnect of a server removed from the config drops its tools
- reconnecting one server leaves the others' clients untouched

`src/tools/mcpReconnect.test.ts`:
- unknown name returns an error listing the configured names
- result text includes the server's state and tool count
