<!-- SPDX-License-Identifier: GPL-3.0-only -->
# LLM General — MCP server (how to let an LLM play GeneralsX)

> The full reference — architecture, engine flags, the wire protocol, what a normal game pays
> (nothing), testing, security, troubleshooting — is [`docs/LLM-GENERAL.md`](../../docs/LLM-GENERAL.md).
> This file is the MCP-client quick start. Exact step-by-step commands to play a match:
> [`docs/PLAY-WITH-AN-LLM.md`](../../docs/PLAY-WITH-AN-LLM.md).

This directory is a **Model Context Protocol (MCP) server** that exposes the
in-game control tools of the GeneralsX (wasm) build. Point any MCP client (Claude
Desktop, Claude Code, or the Phase 6 chat UI) at it and the model can play a full
Command & Conquer: Generals Zero Hour skirmish against the built-in AI.

```
 LLM (Claude)  --MCP stdio-->  mcp-server.mjs  --control.send({op,args})-->
   /control WebSocket  -->  browser gxControl  -->  wasm ControlBridge::tick()
   -->  observe()/apply()  -->  reply back up the chain as the tool result
```

## What's here

| File | Role |
|------|------|
| `mcp-server.mjs` | The MCP server. Run over stdio; boots the game server in-process and forwards each `tools/call` to the game. |
| `tools.mjs` | The six v1 tool definitions (names, descriptions, JSON Schemas, bridge op). Single source of truth. |
| `control-channel.mjs` | Node side of the `/control` WebSocket (Phase 2). `mcp-server` calls its `send()`. |
| `prompts/general-system.md` | System prompt for the playing model. |
| `test/*.test.mjs` | Conformance + forwarding + E2E tests. |

## The six tools

| Tool | Bridge op | Purpose |
|------|-----------|---------|
| `get_game_state` | `observe` | Fog-limited snapshot (economy, structures, army, scouted enemy). |
| `set_build_priorities` | `set_build_list` | Ordered list of structures to build. |
| `set_team_priorities` | `set_team_priorities` | Unit squads to train + priority. |
| `attack` | `attack` | Attack-move offensive teams to a region (warns, never blocks, on fog). |
| `scout` | `scout` | Reveal a region with a cheap unit. |
| `wait` | — | Pass time (server-side sleep, then reports the current frame). |

Region names for `attack`/`scout` come from `get_game_state`'s `map.regions`.

## Prerequisites

1. A built engine at `build/wasm-engine/GeneralsMD/` (`scripts/build-engine.sh z_generals`) and packed assets (`GENERALS_DATA=/path/to/GeneralsZH IN_GAME=1 scripts/pack-assets.sh`).
2. `npm install` in this directory (installs `@modelcontextprotocol/sdk`).
3. System `google-chrome` (or any Chromium) to run the game tab.

## Run it

### 1. Point an MCP client at the server

**Claude Desktop / Claude Code** — add to the client's `mcpServers` config
(`claude_desktop_config.json`, or `.mcp.json` for Claude Code). Use an absolute
path and pick the map / port via `env`:

```json
{
  "mcpServers": {
    "generals": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/generals-dx8wasm/tools/mcp-general/mcp-server.mjs"],
      "env": {
        "PORT": "8100",
        "MAP": "Maps\\Alpine Assault.map",
        "EXTRA": "-bridge"
      }
    }
  }
}
```

Claude Code CLI equivalent:

```bash
claude mcp add generals -s user \
  --env PORT=8100 --env 'MAP=Maps\Alpine Assault.map' --env EXTRA=-bridge \
  -- node /ABSOLUTE/PATH/generals-dx8wasm/tools/mcp-general/mcp-server.mjs
```

- `PORT` — the game's HTTP port (the browser opens `http://127.0.0.1:$PORT/`).
- `MAP` — boots straight into that skirmish (omit for the menu).
- `EXTRA=-bridge` — enables the control bridge, the bridge-controlled player slot, a fighting
  AI opponent and slow-mo (Phase 4). EXTRA is passed to the engine verbatim, so the leading `-`
  is required. Without `-bridge` (or `-control`, the bridge alone) no bridge exists and every
  tool call times out: the tab connects, but nothing in the engine reads the channel.

Starting the MCP server also starts the game's HTTP server in this process. Open
`http://127.0.0.1:8100/` in Chrome so the game tab connects to `/control`; then
the model's tool calls drive that tab.

### 2. Give the model the system prompt

Load `prompts/general-system.md` as the system prompt for the playing model
(recommended model: `claude-opus-4-8`). The tool `description` fields are the
rest of the prompt surface — they're what make the model scout before attacking
and use `wait` to mass forces, and are tunable here without an engine rebuild.

### 3. Watch it play

With the browser tab open and the model connected, ask it to "play a match." It
will loop `get_game_state` → orders → `wait` and you'll see the skirmish unfold
in the browser.

## Tests

```bash
(cd tools/mcp-general && node --test $(ls test/*.test.mjs | grep -v -e wire -e e2e))   # 10 unit suites, no game
node tools/mcp-general/test/tools-list.test.mjs      # tools/list discovery (no game)
node tools/mcp-general/test/tools-forward.test.mjs   # each tool forwards the right op (no game)
node tools/mcp-general/test/e2e.scripted.test.mjs    # full MCP -> game round-trip (boots the game, ~2-4 min)
```

## Notes / v1 limitations

- `attack`/`scout` take a plain-string region (a name from `map.regions`), not a
  curated enum — semantic regions (my_base/enemy_base/…) are a v2 item.
- The MCP server and the game run in the same process (the server imports
  `serve-game.mjs`). This is intentional: the control channel holds one browser
  socket (the game tab), and the server is the Node side of it.
