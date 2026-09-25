<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Play Zero Hour with an LLM — step by step

Exact commands, in order, to have a language model command a skirmish in the browser build. For
how it works, the tool contract and troubleshooting in depth, see [`LLM-GENERAL.md`](LLM-GENERAL.md).

**Any model works, not only Claude.** The game is driven by an MCP server, so any MCP client can
connect: Claude Code, Claude Desktop, Cursor, Cline, or your own. The steps below use Claude Code;
[step 3b](#3b-any-other-mcp-client) has the generic config for other clients.

---

## 0. Pick a mode

| You want to… | Use | What happens |
|---|---|---|
| **Watch the model play** | `-bridge` | AI vs AI. The model steers the China AI; a USA AI fights it. The match runs in slow motion so a model thinking for a few seconds per move keeps up. |
| **Play against the model** | `-control` | You are the USA human player at normal speed. The model steers the China AI opponent. This is the mode for actually **playing**. |

Everywhere below says `-bridge`. For the second mode, replace it with `-control`.

**`-bridge` is not currently watchable as a spectator.** The browser tab under `-bridge` sits in
the AI opponent's (USA, slot 0) seat — there is no usable HUD for the human tab, only the raw
render of the AI's view. A proper spectator camera/overlay is planned
([`superpowers/plans/2026-09-24-llm-spectator-overlay.md`](superpowers/plans/2026-09-24-llm-spectator-overlay.md))
but not built yet. If you want to actually **play**, not just watch logs scroll by, use
`-control`: you get the normal human HUD as the USA player, and the model steers the China AI
against you.

## 1. One-time setup

**First check whether it is already done** — if both files exist, skip straight to step 2:

```bash
ls ~/projects/personal/generals-dx8wasm/build/wasm-engine-release/GeneralsMD/GeneralsXZH.wasm \
   ~/projects/personal/generals-dx8wasm/build/wasm-engine-release/GeneralsMD/assets.data
```

Otherwise:

```bash
cd ~/projects/personal/generals-dx8wasm

# the engine submodule (NOT --recursive: that also clones the engine's own nested
# submodules -- upstream replay tests and reference repos -- which this project never uses)
git submodule update --init engine/GeneralsX

# build the engine — Release: smaller, faster, and what step 2 below points at
BUILD_TYPE=Release bash scripts/build-engine.sh z_generals

# the MCP server's dependencies
(cd tools/mcp-general && npm ci)
```

Release is recommended for actually playing a match — a Debug build works too
(`bash scripts/build-engine.sh z_generals`, then drop `GX_BUILD_DIR` in step 2 below) but runs
noticeably slower, which eats into the model's real-time budget per move.

Then pack **your** retail Zero Hour data into the build (never committed; ~2 GB, a few
minutes). Replace the path with the folder on your machine that holds `INIZH.big`,
`MapsZH.big`, … — `/path/to/GeneralsZH` is a placeholder and will fail as written.
`IN_GAME=1` is required: without it only the menu loads and a match can never start.

```bash
GENERALS_DATA="$HOME/GeneralsX/GeneralsZH" IN_GAME=1 GX_OUT_DIR=build/wasm-engine-release \
  bash scripts/pack-assets.sh
```

(`~/GeneralsX/GeneralsZH` is the script's default location; change it if yours differs.
`GX_OUT_DIR` must match the engine tree you built — `build/wasm-engine-release` for the Release
build above, or drop it to pack into the Debug default `build/wasm-engine`.)

Check it worked: both of these files must exist.

```bash
ls build/wasm-engine-release/GeneralsMD/GeneralsXZH.wasm build/wasm-engine-release/GeneralsMD/assets.data
```

You also need **Chrome or any Chromium**. Firefox and Safari do not run the game.

## 2. Register the MCP server with Claude Code (once)

Run this in any terminal. `-s user` makes it available in every directory; without it, Claude
Code only offers the server in the directory you ran the command from.

```bash
claude mcp add generals -s user \
  -e PORT=8100 \
  -e 'MAP=Maps\Alpine Assault.map' \
  -e EXTRA=-bridge \
  -e GX_BUILD_DIR=build/wasm-engine-release \
  -- node "$HOME/projects/personal/generals-dx8wasm/tools/mcp-general/mcp-server.mjs"
```

To make a `-bridge` match actually watchable in real time in the browser, slow it down less:
`-e 'EXTRA=-bridge -slowmofps 15'` (default is 8 fps, ~0.25×; 15 is a middle ground between
watchable and full speed; `30` is real time).

Check it is registered:

```bash
claude mcp list
```

`generals` should be listed. It may show as not connected until a session starts it — that is
normal, the server only runs while a Claude Code session is open.

Options you can change in that command:

| Variable | Meaning |
|---|---|
| `PORT` | Where the game is served. Change it if 8100 is taken. |
| `MAP` | The map. `Maps\Alpine Assault.map` and `Maps\Armored Fury.map` are known to work. Keep the single quotes: the backslash must reach the server as-is. |
| `EXTRA` | Engine flags. **Must contain `-bridge` or `-control`, with the dash** — without it the server exits at once with a clear error. Add `-aidifficulty medium` (or `hard`) to change the AI level: `-e 'EXTRA=-bridge -aidifficulty medium'`. Add `-slowmofps N` (`1..30`, `30` = real time) to change how fast the match runs relative to real time: `-e 'EXTRA=-bridge -slowmofps 15'` is a good watchable middle ground (default is `8`, ~0.25×). By default the model's AI is Easy and the opponent Medium. |
| `GX_BUILD_DIR` | `build/wasm-engine-release` above; serves the Release tree instead of the Debug default. Leave unset if you built Debug in step 1. |
| `OTEL_DISABLE` | Optional. `-e OTEL_DISABLE=1` stops the decision trace file (`mcp-general.otel.ndjson`, written in the directory Claude Code runs in). |

To switch modes or maps later, remove and re-add:

```bash
claude mcp remove generals -s user
```

## 3a. Start a match (Claude Code)

**1. Start Claude Code** in any directory:

```bash
claude
```

Starting the session starts the MCP server, and the MCP server starts the game server. **There
is no separate command to launch the game:** the page below exists only while a Claude Code
session with the `generals` server is running, and only in a session started *after* step 2.
Check with `/mcp` inside Claude Code: `generals` should show as connected.

To look at the game without the LLM first, run `node scripts/serve-game.mjs` from the repo instead
and open the same URL (the normal game, with its menu). Stop it with Ctrl+C before starting
`claude`, or the two fight over port 8100.

**2. Open the game** in Chrome:

```
http://127.0.0.1:8100/
```

Open exactly **one** tab. A second tab takes over the connection from the first.

**3. Wait for the match to be ready.** Open the browser console (F12 → Console). After 30–60
seconds you should see:

```
[BRIDGE] 258 regions derived
[BRIDGE] bridge opt-in enabled (-bridge): bridge player = knob-having skirmish AI
[BRIDGE] logic slow-mo enabled: 8 fps
[BRIDGE] bound bridge player = 3 (side 'China', skirmishAI=1)
```

**Wait for the last line.** Before it, the model's first look at the game reads the wrong player.
(With `-control` the slow-mo line is absent and the player number may differ.)

**4. Give the model its instructions.** Paste this into Claude Code:

```
Read ~/projects/personal/generals-dx8wasm/tools/mcp-general/prompts/general-system.md and follow
it as your instructions for this session. You are commanding one army in a live Command &
Conquer: Generals Zero Hour skirmish through the "generals" MCP tools. Play the match to the end:
loop get_game_state, decide, issue orders, then wait, and keep going without asking me for
permission between moves. Tell me briefly what you are doing every few cycles.
```

Claude Code will ask permission the first time it uses each `generals` tool. Choose the option to
allow it for the session, or the match stalls on every call.

**5. Watch.** The model loops `get_game_state` → orders → `wait`. In the browser you see the China
base build and its army move out.

**To stop:** end the Claude Code session (`/exit` or Ctrl+C twice). That stops the MCP server and
the game server with it. Close the tab.

## 3b. Any other MCP client

Add this to the client's MCP configuration (Claude Desktop: `claude_desktop_config.json`; Cursor:
`.cursor/mcp.json`; others: see their docs). Use the absolute path on your machine:

```json
{
  "mcpServers": {
    "generals": {
      "command": "node",
      "args": ["/home/YOU/projects/personal/generals-dx8wasm/tools/mcp-general/mcp-server.mjs"],
      "env": {
        "PORT": "8100",
        "MAP": "Maps\\Alpine Assault.map",
        "EXTRA": "-bridge"
      }
    }
  }
}
```

In JSON the backslash is doubled (`\\`). Then follow [3a](#3a-start-a-match-claude-code) from
"Open the game": the same URL, the same wait for the `bound bridge player` line, and the same
instructions pasted to the model. If your client lets you set a system prompt, paste the contents
of `tools/mcp-general/prompts/general-system.md` there instead.

The model needs **tool use** (function calling) and should be able to run a long agentic loop.
Stronger models play better; the tools and prompt were written for Claude Opus.

## 4. If something goes wrong

| You see | Do this |
|---|---|
| The `generals` tools are missing in Claude Code | `claude mcp list`. If absent, redo step 2 with `-s user`. |
| The page at `http://127.0.0.1:8100/` does not load | The server only runs while a Claude Code session is open. Start `claude` first. If the port is taken, re-add with another `PORT`. |
| Every tool call fails: `no browser connected` | Open (or reload) the game tab. |
| Every tool call fails: `reply timeout` | The match is still loading. Wait for the `bound bridge player` console line, then retry. |
| Tool calls stopped working after the MCP server restarted | Reload the tab. It does not reconnect by itself; the match restarts. |
| `set_team_priorities` keeps returning `no requested units matched any team` | Early in the match the AI has no team for that unit yet. Let it `wait` and retry. |
| `attack` returns `no attack-role teams available` | The AI has not built combat units yet. Wait. |
| The model stops after a few moves and asks what to do | Say "keep playing until the match ends; don't ask me between moves". |

More in [`LLM-GENERAL.md` §12](LLM-GENERAL.md).

## What the model can do

Eight tools, all it sees:

| Tool | What it does |
|---|---|
| `get_game_state` | Its economy, base, army, combat state (under attack? losses?), production, build plan (queued/built), and only the enemy units it has actually scouted (fog of war applies) |
| `set_build_priorities` | The order its base builds structures in |
| `set_team_priorities` | Which unit types it trains, by priority (roles like `crusader_tank` map to its own faction's units) |
| `attack` | Send its army to a map region — the executor handles pathing and fighting |
| `scout` | Send one unit to reveal a region |
| `build_now` | Ask for one specific structure right now, ahead of the build plan |
| `train_now` | Train one squad of a unit role right now, ahead of the team priorities |
| `wait` | Let game time pass (1–30 s) |

It never controls individual units or clicks; it turns the knobs of the game's own skirmish AI.

---

*Verified end to end with the repository's scripted MCP client (`tools/mcp-general/test/e2e.scripted.test.mjs`)
under both `-control` and `-bridge`. A full match played by a live Claude Code session has not yet
been recorded — if you play one, add what you saw to [`STATUS.md`](STATUS.md).*
