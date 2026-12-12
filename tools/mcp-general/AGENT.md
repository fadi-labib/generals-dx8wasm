<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# LLM General — MCP server (how to let an LLM play GeneralsX)

> The full reference — architecture, engine flags, the wire protocol, what a normal game pays
> (nothing), testing, security, troubleshooting — is [`docs/LLM-GENERAL.md`](../../docs/LLM-GENERAL.md).
> This file is the MCP-client quick start. Exact step-by-step commands to play a match:
> [`docs/PLAY-WITH-AN-LLM.md`](../../docs/PLAY-WITH-AN-LLM.md).

This directory is a **Model Context Protocol (MCP) server** that exposes the
in-game control tools of the GeneralsX (wasm) build. Point any MCP client (Claude
Desktop, Claude Code, or your own client; the Phase 6 chat UI was never built, `nl-translator.mjs` is a library only) at it and the model can play a full
Command & Conquer: Generals Zero Hour skirmish against the built-in AI.

```
 LLM (Claude)  --MCP stdio-->  mcp-server.mjs  --control.send({op,args})-->
   /control WebSocket  -->  browser gxControl  -->  wasm ControlBridge::tick()
   -->  observe()/apply()  -->  reply back up the chain as the tool result
```

## What's here

| File | Role |
|------|------|
| `mcp-server.mjs` | The MCP server. Run over stdio; boots the game server in-process and forwards each `tools/call` to the game. Exits with its client (stdin close, SIGTERM, SIGINT) so it never orphans the port. |
| `tools.mjs` | The nine tool definitions (names, descriptions with example replies, JSON Schemas, annotations, bridge op). Single source of truth. |
| `validate.mjs` | Checks every call's arguments against its schema before anything reaches the game. |
| `view.mjs` | Slims the snapshot: alias-only `map.regions`, unfinished `build_plan` + `build_plan_done`, no `army.teams`. |
| `changes.mjs` | `changes` since the last snapshot delivered to the caller, and the six `alerts` (`under_attack`, `power_negative`, `cash_unspent`, `match_over`, `economy_stalled`, `no_builders`). |
| `report.mjs` | The plain-text report block of every result. |
| `control-channel.mjs` | Node side of the `/control` WebSocket (Phase 2). `mcp-server` calls its `send()`; rejects after 10 s without a reply, or at once with no tab connected. |
| `prompts/general-system.md` | System prompt for the playing model. |
| `test/*.test.mjs` | Conformance + forwarding + E2E tests. |

## The nine tools

| Tool | Bridge op | Purpose |
|------|-----------|---------|
| `get_game_state` | `observe` | Fog-limited, decision-oriented snapshot (economy, structures, army, combat state, production, `build_plan` (unfinished entries, plus any finished entry still `queued:true`) + `build_plan_done`, team_queue, scouted enemy, `changes`, `alerts`). `{"ready":false,...}` until the bridge binds. `map.regions` carries only the semantic aliases (`my_base`, `enemy_start_N`, `start_N`), plus `map.alias_owners` (the player index behind `my_base` and each `enemy_start_N`). |
| `list_regions` | — (one `observe` server-side) | The full raw waypoint/trigger name list, for when a semantic alias is not enough. |
| `set_build_priorities` | `set_build_list` | Ordered list of structures to build (`effect:"priority_changed"`). |
| `set_team_priorities` | `set_team_priorities` | Unit squads to train + priority (`effect:"priority_changed"`). |
| `attack` | `attack` | Attack-move offensive teams to a region (warns, never blocks, on fog; `effect:"units_ordered"`). |
| `scout` | `scout` | Reveal a region with a cheap unit (`effect:"units_ordered"`). |
| `build_now` | `build_now` | Ask for one specific structure right now, ahead of the build plan (`effect:"requested_now"`). |
| `train_now` | `train_now` | Train one squad of a unit role right now, ahead of team priorities (`effect:"requested_now"`). |
| `wait` | — | Advance the GAME clock by N seconds (polls `observe`, game time not wall time under slow-mo) and return the final snapshot; its `losses_since_last_observe` covers everything since your last delivered look. |

Region names for `attack`/`scout` come from `get_game_state`'s `map.regions`, which carries
`my_base` and `enemy_start_1..N` (once your command center is found) plus `start_N` (a start
position with no enemy found at it); raw waypoint/trigger names come from `list_regions`.

Every successful tool result carries a short plain-text report (block 1) plus the same data as
compact JSON (block 2); no `structuredContent` (Claude Code 2.1.283 shows only structuredContent
when a result has it, hiding the report — see docs/LLM-GENERAL.md "Result format"). Only an
`isError:true` result keeps one block; a reply timeout or a missing game tab comes back as a
plain-language explanation of what it can mean and what to do, with the raw channel message in
parentheses.

## Prerequisites

1. A built engine (`scripts/build-engine.sh z_generals` for `build/wasm-engine/GeneralsMD/` — Debug,
   what the harness/dev server default to; `BUILD_TYPE=Release scripts/build-engine.sh z_generals`
   for `build/wasm-engine-release/GeneralsMD/` — what the wire tests point at via
   `GX_BUILD_DIR=build/wasm-engine-release`, and what you want for actually playing a match: a
   Debug wasm is roughly an order of magnitude larger) and packed assets (`GENERALS_DATA=/path/to/GeneralsZH IN_GAME=1 scripts/pack-assets.sh`).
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
- `MAP` — boots straight into that skirmish. Required in practice: `-bridge` sets up its slots in
  the `-file` bootstrap, and a menu-started game gives the bridge nothing to bind to.
- `EXTRA=-bridge` — enables the control bridge, the bridge-controlled player slot, a fighting
  AI opponent and slow-mo (Phase 4). EXTRA is passed to the engine verbatim, so the leading `-`
  is required. Without `-bridge` (or `-control`, the bridge alone) the server exits at once with
  `[mcp-general] fatal: EXTRA must contain -bridge (or -control)` (exit code 2).

Starting the MCP server also starts the game's HTTP server in this process. Open
`http://127.0.0.1:8100/` in Chrome so the game tab connects to `/control`; then
the model's tool calls drive that tab.

### 2. Give the model the system prompt

Load `prompts/general-system.md` as the system prompt for the playing model
(any current Claude model; every recorded match used Sonnet, `claude-sonnet-5`. The chat-mode helper `nl-translator.mjs` defaults to `claude-opus-4-8`). The tool `description` fields are the
rest of the prompt surface — they're what make the model scout before attacking
and use `wait` to mass forces, and are tunable here without an engine rebuild.

### 3. Watch it play

With the browser tab open and the model connected, ask it to "play a match." It
calls `get_game_state` once, then loops orders → `wait` (which returns the new state, so one call
per cycle; `get_game_state` again only after an interrupted `wait`), and you'll see the skirmish
unfold in the browser.

## Tests

```bash
(cd tools/mcp-general && node --test $(ls test/*.test.mjs | grep -v -e wire -e e2e))   # the engine-free unit suite, no game
node tools/mcp-general/test/tools-list.test.mjs      # tools/list discovery (no game)
node tools/mcp-general/test/tools-forward.test.mjs   # each tool forwards the right op (no game)
node tools/mcp-general/test/e2e.scripted.test.mjs    # full MCP -> game round-trip (boots the game, ~2-4 min)
```

The engine-free unit suite is also run by `scripts/ci.sh` (fast path, no browser, no engine).

## Notes / known limitations

- `attack`/`scout` take a plain-string region — `map.regions` lists `my_base`, `enemy_start_1..N`
  (once your command center is found) and `start_N` (a start position with no enemy found at it),
  plus `map.alias_owners`; `list_regions` returns every raw waypoint/trigger name on the map.
- The MCP server and the game run in the same process (the server imports
  `serve-game.mjs`). This is intentional: the control channel holds one browser
  socket (the game tab), and the server is the Node side of it.
- `match` (`ongoing`/`won`/`lost`) comes from the engine's `VictoryConditions`. `lost` is
  reliable in 1v1; with 3+ sides the engine only declares a result once one alliance remains.
  Both `lost` and `won` have been seen in live model-driven matches (2026-09-28).
