<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# LLM General — letting a language model command a Zero Hour skirmish

**Status: working, opt-in, machine-verified.** An external model (or a person typing plain
English) issues high-level orders — what to build, which squads to train, where to attack, where
to scout — and the game's own skirmish AI executes them: pathing, targeting, base layout, micro.
The model plays the general; the engine's `AISkirmishPlayer` plays the army.

**Nothing here runs unless you ask for it.** Without the `-control` or `-bridge` engine flag the
bridge object is never created, the page never loads the control client, the dev server never
opens the `/control` endpoint, and the static export (`scripts/build-static.mjs`) is byte-for-byte
what it was before this feature existed. [§9](#9-what-it-costs-a-normal-game) lists every line
a normal game executes because of this feature; all of them are flag tests.

The story of how it got here (timeline, v1, the first live match, v2, the headless matches, the
merge) is [`LLM-GENERAL-JOURNEY.md`](archive/LLM-GENERAL-JOURNEY.md).

This document is the durable reference: how it works, how to run it, the wire contract, how to
test it, what is known to be missing. The implementation log is
an earlier results log; the MCP server's own
README is [`../tools/mcp-general/AGENT.md`](../tools/mcp-general/AGENT.md).

---

## Contents

1. [The idea in one paragraph](#1-the-idea-in-one-paragraph)
2. [Architecture](#2-architecture)
3. [Engine flags](#3-engine-flags)
4. [Quick start: play a match with Claude](#4-quick-start-play-a-match-with-claude)
5. [The nine tools](#5-the-nine-tools)
6. [The wire protocol](#6-the-wire-protocol)
7. [Human-via-chat mode](#7-human-via-chat-mode)
8. [Telemetry](#8-telemetry)
9. [What it costs a normal game](#9-what-it-costs-a-normal-game)
10. [Testing](#10-testing)
11. [Security model](#11-security-model)
12. [Troubleshooting](#12-troubleshooting)
13. [Known limitations and open items](#13-known-limitations-and-open-items)
14. [File map](#14-file-map)

---

## 1. The idea in one paragraph

Generals' skirmish AI is already a complete player: it keeps a **build list** (the order it
constructs its base), a set of **production team templates** with priorities (which squads it
trains), and it attacks and scouts on its own. Those are knobs. This feature exposes a handful of
them over a WebSocket, so a model outside the game can read a **fog-limited** snapshot of the
match and turn the knobs — reorder the build list, reprioritise the teams, attack-move the army at a
region, send one unit to look at a region. It never adds a second AI or moves units itself beyond
those orders; it steers the AI the game already has. Because the model thinks in seconds and the
game in frames, the match can run in **slow motion** (`-slowmo`, bundled into `-bridge`) so a 1–5 s
model round-trip is still a live decision.

## 2. Architecture

```
  MCP client (Claude Desktop / Claude Code / chat UI)
        │  MCP over stdio: tools/list, tools/call
        ▼
  tools/mcp-general/mcp-server.mjs ──imports──▶ scripts/serve-game.mjs   (same Node process)
        │  control.send({id, op, args})               │ serves the game page + /mqtt + /control
        ▼                                             ▼
  tools/mcp-general/control-channel.mjs ◀── WebSocket ws://127.0.0.1:PORT/control
        (Node side: frames JSON, matches replies by id)        ▲
                                                               │
  browser tab ─ web-mp/control.js  (window.gxControl: an inbox + the WS)
        ▲  MAIN_THREAD_EM_ASM: gxControl.poll() / gxControl.deliver()
        │
  wasm game pthread ─ ControlBridge::tick()  (once per rendered frame, -control/-bridge only)
        ├─ observe()  → fog-limited JSON of the bound player's view
        └─ apply(op)  → set_build_list / set_team_priorities / attack / scout / build_now / train_now
```

Five pieces, top to bottom:

| Piece | Where | What it does |
|---|---|---|
| **MCP server** | `tools/mcp-general/mcp-server.mjs` | Speaks MCP over stdio. Each `tools/call` becomes one control op; the reply JSON is the tool result. Boots `serve-game.mjs` in-process so the game server and the channel live together. |
| **Tool definitions** | `tools/mcp-general/tools.mjs` | The nine tools: names, descriptions, JSON Schemas, and the bridge `op` each compiles to. The descriptions are the model's manual; edit them here, no rebuild. |
| **Control channel (Node)** | `tools/mcp-general/control-channel.mjs` | Server side of `/control`. Zero-dependency RFC 6455 framing shared with the MQTT relay (`web-mp/ws-frame.mjs`). `send()` assigns an id, writes a text frame, resolves on the matching `{id,result}`, rejects after 10 s or at once if the tab disconnects. |
| **Control client (browser)** | `web-mp/control.js` | Defines `window.gxControl` on the main thread before the engine loads, opens the WS, queues incoming requests. The engine polls the queue and delivers replies through it. |
| **ControlBridge (engine)** | `engine/GeneralsX/GeneralsMD/Code/GameEngine/Source/GameLogic/ControlBridge.{h,cpp}` | Created at map load under the flag. `tick()` drains one request per rendered frame, binds itself to the "knob-having" skirmish AI, answers `observe`, applies write-ops to that player. |

Why the render loop and not the logic loop: headless the logic clock is slow and under `-slowmo`
it is deliberately slower, but the page still renders at display rate. Draining the channel from
`wasm_engine_frame()` keeps a round-trip responsive regardless of how slow the simulation runs.

Why the engine, not JavaScript: the build list, team prototypes, shroud status and AI orders exist
only inside the game. The bridge is ~1,500 lines of C++ that reads them through the same interfaces
the game UI uses (`Player::getBuildList`, `TeamPrototype`, `Object::getShroudedStatus`,
`AIUpdateInterface::aiAttackMoveToPosition`) — no hidden information, no privileged writes.

## 3. Engine flags

These are engine arguments. Locally they go through `EXTRA` on `serve-game.mjs`, which passes them
**verbatim** — the leading `-` is required, `EXTRA=bridge` is silently ignored by the engine.

| Flag | Effect | Use it for |
|---|---|---|
| `-control` | Create the `ControlBridge` and drain `/control` each frame. **Nothing else changes**: slot 0 stays the human, real-time speed. | Wire tests; driving a human-vs-AI skirmish from outside; a human observer who wants the bot to steer the AI opponent. |
| `-bridge` | Everything `-control` does, **plus**: `-slowmo`; slot 0 becomes a **fighting AI opponent** (USA) instead of the human; slot 1 (China) is the AI the bridge steers, and the bridge binds to it by faction so it can never grab the opponent. | Letting a model play a full match against the built-in AI. This is what the MCP config uses. |
| `-slowmo` | Scale logic time to 8 logic fps (~0.25×) via `FramePacer`; rendering stays at full rate. Independent of the bridge. | Watching anything in slow motion; giving a slow decision loop time. |
| `-slowmofps N` | Set the logic fps `-slowmo`/`-bridge` run at, `1..30` (`30` = real time; default `8`). | Tuning how much real time the model gets per game second: lower for a slower, more watchable match; `30` to run the bridge at full speed. |

Combine with the existing flags freely: `-file <map>` (boot straight into a skirmish; **required**
for `-bridge`'s slot setup, which lives in the `-file` bootstrap), `-aidifficulty easy|medium|hard`,
`-stress`.

**Multiplayer is excluded by design.** A LAN or Internet match is deterministic lockstep: every
peer must apply the same commands in the same frame, and the bridge writes one machine's state
directly. So even with `-control` on, the bridge is created **inert** for any multiplayer game
(`GameLogic::isInMultiplayerGame()` at map load) and logs `[BRIDGE] inactive: multiplayer match`.
Every op then times out on the Node side; nothing reaches the simulation.

Difficulty under `-bridge`:

| | Opponent (slot 0, USA) | Bridge-steered AI (slot 1, China) | Game difficulty |
|---|---|---|---|
| default | Medium | Easy | Easy |
| `-aidifficulty hard` | Hard | Hard | Hard |
| `-stress` | Brutal + huge cash | Brutal + huge cash | Hard |

The Easy-vs-Medium default is deliberate — the model supplies the strategy, so the bridge AI's own
level matters less — but it also sets that AI's economy handicap. Pass `-aidifficulty medium` to
level the field; see [§13](#13-known-limitations-and-open-items).

## 4. Quick start: play a match with Claude

> **Just want to play?** [`PLAY-WITH-AN-LLM.md`](PLAY-WITH-AN-LLM.md) has the exact commands, in
> order, for Claude Code and for any other MCP client. This section is the reference behind it.

### Prerequisites

1. A built engine at `build/wasm-engine/GeneralsMD/` — `bash scripts/build-engine.sh z_generals`
   (Debug) or `BUILD_TYPE=Release bash scripts/build-engine.sh z_generals`, then point at it with
   `GX_BUILD_DIR=build/wasm-engine-release`.
2. Packed assets: `GENERALS_DATA=/path/to/GeneralsZH IN_GAME=1 bash scripts/pack-assets.sh` (your
   own retail data; never committed). `IN_GAME=1` is required — without it only the menu loads.
3. `cd tools/mcp-general && npm ci` — installs the MCP SDK, the OpenTelemetry SDK and (for chat
   mode only) the Anthropic SDK.
4. Chrome or any Chromium. Firefox and Safari do not run the game (see the BYO capability check).

### Step 1 — register the MCP server

The server **is** the game server: starting it starts `serve-game.mjs` in the same process, with
the map, port and flags taken from `env`. Use an absolute path.

Claude Code (`-s user` registers it for every directory; the default scope is only the
directory you run the command in):

```bash
claude mcp add generals -s user \
  --env PORT=8100 --env 'MAP=Maps\Alpine Assault.map' --env EXTRA=-bridge \
  -- node /ABSOLUTE/PATH/generals-dx8wasm/tools/mcp-general/mcp-server.mjs
```

Claude Desktop (`claude_desktop_config.json`) or Claude Code project config (`.mcp.json`):

```json
{
  "mcpServers": {
    "generals": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/generals-dx8wasm/tools/mcp-general/mcp-server.mjs"],
      "env": {
        "PORT": "8100",
        "MAP": "Maps\\Alpine Assault.map",
        "EXTRA": "-bridge",
        "GX_BUILD_DIR": "build/wasm-engine-release"
      }
    }
  }
}
```

| Variable | Meaning |
|---|---|
| `PORT` | HTTP port of the game server (default 8100). `AUTO_PORT=1` picks the next free one. |
| `MAP` | Map to boot straight into. `Maps\Alpine Assault.map` and `Maps\Armored Fury.map` are in the static cache. Required: `-bridge` sets up its slots in the `-file` bootstrap. |
| `EXTRA` | Engine flags, verbatim. **Must contain `-bridge` or `-control`** or the server exits with code 2 rather than time out every call. |
| `GX_BUILD_DIR` | Serve a Release tree instead of `build/wasm-engine`. |
| `OTEL_FILE` / `OTEL_DISABLE` | Where the decision trace goes / turn it off ([§8](#8-telemetry)). |

Everything the server logs goes to **stderr** — stdout belongs to MCP.

### Step 2 — open the game tab

Open `http://127.0.0.1:8100/` in Chrome. The page loads `control.js`, which connects to
`/control`; the engine boots the skirmish; after ~30–60 s the stderr log shows

```
[BRIDGE] 258 regions derived
[BRIDGE] bridge opt-in enabled (-bridge): bridge player = knob-having skirmish AI
[BRIDGE] logic slow-mo enabled: 8 fps
[BRIDGE] bound bridge player = 3 (side 'China', skirmishAI=1)
```

The last line is the one that matters: until it appears, `get_game_state` replies
`{"ready":false,"reason":"...","frame":N,"match_id":M}` instead of a snapshot — the model should `wait` and
look again rather than act on it. You are watching an AI-vs-AI match; you are not a participant.
To play against the bot yourself, use `-control` instead and the bot steers your opponent.

### Step 3 — give the model its orders

Load [`../tools/mcp-general/prompts/general-system.md`](../tools/mcp-general/prompts/general-system.md)
as the system prompt and say "play a match". The prompt sets up the loop the tools are designed
around:

```
get_game_state (start, or after an interrupted wait)
       │
       ▼
     decide  →  set_build_priorities / set_team_priorities / build_now / train_now / attack / scout
       ▲                                                                              │
       └──────────────── wait(seconds): returns the new state ◀───────────────────────┘
```

One MCP call per decision cycle: `wait` hands back the snapshot, so `get_game_state` is needed only
at the start and after a `wait` that comes back `interrupted`.

A model that follows it scouts before attacking, masses with `wait` instead of trickling units,
and rebuilds toward what beat it. The tool descriptions in `tools.mjs` do most of that work; they
are tunable without touching the engine.

### Without an MCP client

Everything below the MCP layer works from Node directly, which is how the tests drive it:

```js
process.env.PORT = '8100';
process.env.MAP = 'Maps\\Alpine Assault.map';
process.env.EXTRA = '-control';
const { control } = await import('./scripts/serve-game.mjs');   // starts the server
// ... open http://127.0.0.1:8100/ in Chrome, wait for "[BRIDGE] bound bridge player" ...
const state = await control.send({ op: 'observe', args: {} });
await control.send({ op: 'set_build_list', args: { order: ['power_plant', 'supply_center', 'war_factory'] } });
await control.send({ op: 'attack', args: { target_region: state.map.regions[0] } });
```

## 5. The nine tools

**Result format.** Every successful `tools/call` result carries the same data two ways: the first
text block is a short (at most 6-line), plain-text report meant to be read at a glance
(`tools/mcp-general/report.mjs`); the second text block is the compact JSON shown in the reply
tables below. Deliberately **no `structuredContent`**: no tool declares an `outputSchema`, so it is
optional, and Claude Code 2.1.283 was found (a live model-driven match, 2026-09-28) to pass the
model *only* `structuredContent`, as a JSON string, whenever a result carries it — dropping the
text blocks entirely, so the model never saw a single report line across 71 tool calls. Omitting
`structuredContent` is what makes the client fall back to showing the text blocks. An `isError:true`
result (a bad call, a control-channel failure) keeps a single text block, the error message.

Declared in `tools/mcp-general/tools.mjs`, served by `tools/list`. Column three is the control-op
the tool compiles to; `wait` has none. Every accepted write reply carries an `effect` field so the
caller can tell what kind of thing just happened: `priority_changed` (the two `set_*` tools —
the AI acts on its own schedule), `units_ordered` (`attack`, `scout` — immediate), or
`requested_now` (`build_now`, `train_now` — immediate request, not yet built). `tools/list` also
carries an `annotations` object per tool (MCP `ToolAnnotations`): `readOnlyHint`/`destructiveHint`/
`idempotentHint`/`openWorldHint`, so a client can tell reads from writes without parsing prose.

| Tool | Args | Op | Reply (`result`) |
|---|---|---|---|
| `get_game_state` | — | `observe` | The snapshot below, or `{"ready":false,"reason":"...","frame":N,"match_id":M}` before the bridge binds. A failed op comes back as the engine's `{accepted:false, reason:"..."}` (no `ready`, e.g. "exception in bridge op"), unchanged; the report renders it as `REFUSED: <reason>`, and any reply that is not `ready:true` as not ready — never as a snapshot headline. Neither gets `changes`/`alerts` or moves a baseline. |
| `list_regions` | — | `observe` (server-side) | `{ready:true, regions:[...all names...], aliases:[...alias names...]}`, or the engine's `ready:false` reply unchanged. `regions` is the full raw waypoint/trigger list `get_game_state`'s `map.regions` no longer carries; the list does not change during a match. The engine can also answer a failed op with `{accepted:false, reason:"..."}` (no `ready` field, e.g. "exception in bridge op"); the report renders that as `REFUSED: <reason>`, and any other reply lacking `regions` as not ready. |
| `set_build_priorities` | `order: string[1..12]` of `power_plant` `supply_center` `barracks` `war_factory` `airfield` `defense_turret` `tech_center` `superweapon` | `set_build_list` | `{accepted, effect:"priority_changed", applied_order:[...], dropped:[...]}` — `applied_order` is read back from the mutated list; `dropped` names requested items that have no (further) entry in the plan. `supply_center` and `defense_turret` normally have none: use `build_now`. |
| `set_team_priorities` | `teams: [{unit, priority 1..10, count?}]` with `unit` ∈ `ranger` `missile_defender` `crusader_tank` `humvee` `tomahawk` `raptor_jet` | `set_team_priorities` | `{accepted, effect:"priority_changed", active_teams:[{name, priority}]}` — the prototypes actually touched. The MCP server replaces that list (60+ names) with `set` (the request) and `teams_changed` (how many). |
| `attack` | `target_region: string`, `keep_home?: 0..100` | `attack` | `{accepted, effect:"units_ordered", teams_committed:N, kept_home:N, target, warning?}` — `keep_home` units, the ones nearest our base, get no order; — despite its name, `teams_committed` counts units ordered, not teams (`ControlBridge.cpp`); `warning` present when the region is fogged. Fog **never** blocks the order. |
| `scout` | `region: string` | `scout` | `{accepted, effect:"units_ordered", scout_dispatched:"<template>", region}` — the cheapest INFANTRY/VEHICLE, an idle one if there is one, on a plain move. |
| `build_now` | `structure: string` (one of the `set_build_priorities` structures) | `build_now` | `{accepted, effect:"requested_now", template:"<TemplateName>"}` — one structure requested ahead of the build plan. `supply_center` and `defense_turret` are not in the plan; each call adds one through the same engine calls the AI scripts use, which pick the site. Confirm it in `build_plan` in the next snapshot (`wait`'s `state` or `get_game_state`); requested is not built. |
| `train_now` | `unit: string` (one of the `set_team_priorities` roles) | `train_now` | `{accepted, effect:"requested_now", team:"<TeamPrototypeName>"}` — one squad requested ahead of team priorities. Confirm in `team_queue` (an entry `{team:<that name>, priority:true}` appears at once), then `production`. |
| `wait` | `seconds: 1..30` (default 5) | — | `{accepted, completed, waited_game_seconds, wall_seconds, frame, state}` — counts **game** seconds (polls `observe` every 500 ms, **50 s wall cap** — finding C: 120 s was longer than several generic MCP clients' own default request timeout, so the client would time out before the bridge ever gave up). The clock only starts at the first snapshot that is both `ready:true` and reports a finite `frame` (the bridge sends a frame on `ready:false` replies too, e.g. before the player is bound, so a finite frame alone does not mean the match is ready); snapshots before that are polled through and contribute nothing. That first ready snapshot is the clock baseline only. `state` is delivered exactly like a `get_game_state` result, so its `losses_since_last_observe` covers everything since the caller's last delivered snapshot — every internal observe of the wait, the baseline included, and anything a cancelled or failed call observed before it (derived from the cumulative `losses`, see the snapshot notes below). `completed:true` means the requested game seconds fully elapsed before the wall cap; `completed:false` means the cap cut the wait short, or, with `match_over:true`, that the match ended. `frame` mirrors `state.frame` at the top level (backward compat for callers that read it there directly). `state` is the final snapshot. If an observe comes back as the engine's error reply (`{accepted:false, reason}`) before the baseline, the wait stops at once with `{accepted:false, completed:false, refused:true, reason, wall_seconds}` (report: `REFUSED: <reason>`) instead of polling it until the cap. If no ready snapshot arrives by the wall cap: `{accepted:false, completed:false, reason:'game not ready (bridge player not bound)', wall_seconds}`. The cap is injectable in-process (`createMcpServer({..., waitWallCapMs})`) for tests. **After the baseline, if a polled snapshot is no longer ready, or its `match_id` differs from the baseline's (a match reset/restart mid-wait), the wait stops immediately and returns `{accepted:false, completed:false, interrupted:true, reason:'match reset: match_id changed'`, `'game stopped being ready'` or `'bridge refused observe: <reason>'`, `waited_game_seconds` (up to the last good snapshot), `wall_seconds}` — no `state` is built by mixing two matches. Nothing is delivered, so no loss is lost: the next delivered snapshot of the same match covers them, and a new match starts from its own counters (see the snapshot notes).** If the MCP client cancels a `wait` (`notifications/cancelled`) while it is polling — including a cancel that lands during the very last internal `observe` — the wait stops promptly (checks before and after each internal `observe` and between polls) instead of continuing to consume observes whose result would reach no reply; it delivers nothing, so the next delivered snapshot still covers the losses its observes saw; its reply is `{accepted:false, completed:false, cancelled:true, wall_seconds}` (which the SDK discards anyway). A failed poll (control-channel error) returns the error and likewise loses nothing. |

Every write-op can answer `{accepted:false, reason:"..."}`. The reasons are fixed strings:
`missing or empty args.order[]`, `no build list to reorder`, `no requested items matched the build
list`, `no player list`, `no team prototypes to prioritize`, `no requested units matched any team`, `unknown region`,
`no attack-role teams available`, `no scoutable unit available`, `missing args.target_region`,
`missing args.region`, `missing args.structure`, `missing args.unit`, `<role> is not in this
faction's build list`, `no team trains <role>`, `bridge player not bound yet`, `exception in
bridge op`, `request too large (...)`, and two more from `build_now`/`train_now`'s own precondition
checks (final-fixes.md §A — they mirror what the AI's `buildSpecificAIBuilding`/
`buildSpecificAITeam` would themselves refuse, instead of always claiming `requested_now`):
`every <role> in the build list is already built or queued` (every matching build-list entry is
already built or already flagged for a priority build) and `cannot train <team> now: <why>` (e.g.
"unit building is disabled for this player", "singleton team already exists", or "required
factories/tech missing for <unit>"). `supply_center` and `defense_turret` have their own: `cannot build a supply
center now: required buildings missing`, `no unclaimed supplies with a free building site near them`, `no free site for
another base defense`. `attack`: `keep_home leaves nobody to attack with`.

**Not counted.** `army` and `enemy` list real units and buildings only. Missiles, wrecks, debris, satellite pings and
the off-map `ChinaArtilleryCannon` of an artillery strike are objects in the engine and are left out.

**Regions.** `attack`/`scout` take a name from `get_game_state`'s `map.regions`, which now carries
only the semantic aliases, all of them `Player_N_Start` waypoints (empty until our command center
is found):
- `my_base` — the start nearest our command center.
- `enemy_start_1..K` — one per **enemy player** (`getRelationship(...) == ENEMIES`, the same test
  as `enemy.players`): the start nearest that player's command center that is not already ours or
  another enemy's. Resolved lazily like `my_base` (a player without a command center yet is
  retried on the next observe/attack/scout) and cached for the match, so a destroyed enemy command
  center keeps its alias. Numbers are append-only in resolution order (player-index order among
  players resolved together) and never renumber.
- `start_N` — every other start, named by its waypoint number (`Player_3_Start` → `start_3`):
  empty slots, allies, or an enemy whose command center was never found. Addressable, but not
  called an enemy. When such a start is later claimed by an enemy it becomes `enemy_start_K` and
  `start_N` stops resolving (the bridge answers exactly the names the snapshot lists).

Once resolved, `my_base` and every `enemy_start_N` are fixed for the match: the relationship is
only checked when a start is first claimed, so a player that stops being an enemy keeps its alias.

`map.alias_owners` gives the player index behind `my_base` and each `enemy_start_N`
(`{"my_base": 3, "enemy_start_1": 2}`; `start_N` has no owner), so a client or test can check a
destination against `enemy.players[*].player`; the MCP view keeps it and `list_regions` returns
and renders it. Under the bare `-file`/`-bridge` launch only slots 0 (USA, `Player_1_Start`) and 1
(China, `Player_2_Start`) are filled, so a 4-start map reads `my_base`, `enemy_start_1`,
`start_3`, `start_4` (`regions-4start.wire.test.mjs`, Tournament Island). Call `list_regions` for
the full raw waypoint/trigger list (~250 names on Alpine Assault, mostly noise) when a raw location
is needed for a specific attack or scout target. Both `attack`/`scout` echo back whichever name was
requested, alias or raw.

`regionByName` (`ControlBridge.cpp`) tries the semantic aliases first, but an alias that fails to
*resolve* (before `my_base` binds, a malformed suffix, or an out-of-range number) falls through to
the raw waypoint/trigger lookup instead of refusing outright -- a map with a raw waypoint/trigger
literally named `my_base`, `enemy_start_N` or `start_N` can still be targeted by that raw name. A
*resolved* alias still wins outright (it never reaches the raw lookup); an unresolved alias with no
raw name to match still refuses, exactly as before.

**Logical names → templates.** The bridge matches logical names against `ThingTemplate` names by
keyword (`ControlBridge.cpp`, `kLogicalMap` / `kUnitLogicalMap`). The unit names are USA-flavoured
but they are **roles**, resolved per faction — the bridge player is normally the China AI:

| Logical name | USA | China | GLA |
|---|---|---|---|
| `ranger` | Ranger | Red Guard | Rebel |
| `missile_defender` | Missile Defender | Tank Hunter | Tunnel Defender |
| `crusader_tank` | Crusader | Battlemaster | Scorpion |
| `humvee` | Humvee | Gattling Tank | Technical |
| `tomahawk` | Tomahawk | Inferno Cannon, Nuke Cannon | Scud Launcher |
| `raptor_jet` | Raptor | MiG | — (dropped) |

Structures follow the same idea (`superweapon` → Particle Cannon / Nuclear Missile / Scud Storm,
`defense_turret` → Patriot, Firebase / Gattling Cannon, Bunker / Stinger Site, Tunnel Network). A
raw template name or substring also works (`"BattleMaster"`, `"AmericaTankCrusader"`), but the MCP
schema only admits the logical names, so through MCP the table is what counts.

### The `get_game_state` snapshot

This is the JSON block of a `get_game_state` result (and of `wait`'s `state`) as the MCP server
returns it: the engine's reply, slimmed by `view.mjs` and extended with `changes`, `alerts` and
`build_plan_done`. Shape, key names and key order are exact; the values are illustrative (the
`match_id` is a real one from a 2026-09-28 match: wall-clock seconds at map load).

```jsonc
{
  "ready": true, "frame": 4123, "match_id": 1790552622, "speed": 1, "match": "ongoing",
  "self": { "faction": "China", "cash": 8250,
            "power": { "produced": 10, "consumed": 7, "surplus": 3 },
            "under_attack": true, "last_attacked_seconds_ago": 3.2, "attackers_this_match": [2] },
  "economy": { "supply_collectors": 3, "income_per_min": 1800 },
  "structures": { "ChinaCommandCenter": 1, "ChinaPowerPlant": 2, "ChinaSupplyCenter": 1 },
  "army": { "total": 9, "by_type": { "ChinaVehicleDozer": 1, "ChinaVehicleSupplyTruck": 3, "ChinaTankBattleMaster": 5 } },
  "production": [ { "factory": "ChinaWarFactory", "item": "ChinaTankBattleMaster", "kind": "unit", "percent": 42, "remaining": 2 } ],
  "build_plan": [ { "template": "ChinaPowerPlant", "built": false, "under_construction": false, "queued": true } ],
  "team_queue": [ { "team": "China Big Base Expanders1", "priority": true },
    { "team": "China H 1ST Wave Rush1", "priority": false } ],
  "enemy": { "players": [ { "player": 2, "is_ai": true, "faction": "America",
               "last_seen": { "structures_seen": {}, "army_seen": { "AmericaVehicleHumvee": 2 } },
               "visible_objects": 2, "threats_near_me": [ { "type": "AmericaVehicleHumvee", "count": 2 } ] } ] },
  "losses": { "units_lost": 2, "buildings_lost": 0, "units_destroyed": 5, "buildings_destroyed": 0,
    "units_built": 14, "buildings_built": 6 },
  "losses_since_last_observe": { "units_lost": 0, "buildings_lost": 0, "units_destroyed": 1,
    "buildings_destroyed": 0, "units_built": 1, "buildings_built": 0 },
  "map": { "regions": ["my_base", "enemy_start_1"], "alias_owners": { "my_base": 3, "enemy_start_1": 2 } },
  "changes": { "units_new": { "ChinaTankBattleMaster": 1 }, "enemy_seen": { "AmericaVehicleHumvee": 2 } },
  "alerts": ["under_attack"],
  "build_plan_done": 3
}
```

The report block for the same result reads:

```
China | cash 8250 | power +3 | 9 units | match ongoing
Since last look: units new: ChinaTankBattleMaster x1; enemy seen: AmericaVehicleHumvee x2; totals: destroyed 1 unit
Alerts: under_attack
Threats near base: AmericaVehicleHumvee x2
Building: ChinaTankBattleMaster (42%)
```

`Since last look` also renders `losses_since_last_observe` (the engine's own cumulative loss
COUNTERS) as one `totals:` clause at the end of the line, after any per-template parts from
`changes` -- e.g. `totals: lost 1 building, destroyed 2 units` (singular/plural per count). This
is deliberately never worded as a bare `lost ...`/`destroyed ...` clause on its own: a per-template
part from `changes` can also read `lost <Template>` (one building named by the build plan/
structures diff), and pairing that with an identically-worded counter clause for the SAME loss
used to read as two losses ("lost AmericaPowerPlant; lost: 1 building") when it was one. A Power
Plant destroyed and a new one started in the same interval nets to zero in `structures`, but
`changes` still reports both (`structures_lost` and `structures_started`, from the build plan; see
below), and the `totals:` clause's `lost 1 building` shows on the line too.

`enemy.*` counts **only objects currently visible to the bound player** — the same
`getShroudedStatus` gate the human UI uses. An unscouted base is absent, not zero.
`under_attack` is true if we took damage within the last 10 game seconds;
`last_attacked_seconds_ago` is `null` if never attacked this match. `attackers_this_match` is
**cumulative for the whole match, enemies only** (every enemy player index that has ever
attacked us, not just recently — allied/self damage is filtered out by relationship), unlike
`under_attack`/`last_attacked_seconds_ago` which are recency-gated. `threats_near_me`
lists visible enemy units within 500 world units (XY only, ignoring height) of any of our
structures, `[{type,count}]` sorted by count, per enemy player. `production[].remaining` is an
**integer quantity** (how many more of that item are queued behind/including this one), not a
time — use `percent` for progress on the item currently building. `build_plan` is the bound
player's own build list, in order, **trimmed to unfinished entries, plus any finished entry that
is still `queued:true`** (so a `build_now` refusal like "already built or queued" always names an
entry the model can still see); each entry is `{template, built, under_construction, rebuilding, queued}`
where `built` means a live structure exists for that entry (construction has started),
`under_construction` tells a scaffold (`true`) from a finished structure (`false`; a GLA rebuild
hole reports `built:true, under_construction:true`, matching `build_now`, which treats it as
already built; `rebuilding:true` marks that hole), and `queued` is the priority-build flag `build_now` sets — the direct read-back of
a `build_now` order: after `build_now` accepts, the matching entry's `queued` turns `true`.
`queued` is never cleared once set — a finished entry keeps `queued:true`, and a later `build_now`
for the same structure is refused as "already built or queued" even after it was destroyed; the AI
still rebuilds it as a priority. Only the finished, **unqueued** entries are dropped from
`build_plan`; they are counted in the sibling field `build_plan_done` (an integer). `team_queue` is
the bound AI's team build queue, head first (`[]` if the player has no AI); each entry is
`{team, priority}` where `team` is the team prototype name and `priority` is the flag only a
priority request sets — the direct read-back of a `train_now` order: after `train_now` accepts,
an entry `{team:"<the reply's team>", priority:true}` appears at once. `priority:true` also
appears on an entry a map or skirmish script queues via its own build-team action
(`ScriptActions.cpp` -> `Player::buildSpecificTeam`, the same engine call `train_now` drives) — it
is not exclusive to `train_now`. The AI's own autonomous choices read `priority:false` (its
emergency dozer/supply-truck entries are `priority:true` but carry the player's default team
name). The flag never clears on a queued entry; the entry leaves the queue when the team is fully
built (it then fights under that name), its build time runs out, or it is destroyed. The engine reads the queue through `Player::getAIPlayer()`, a read-only getter added
for the bridge. `structures` counts every owned structure of that kind regardless of build
status, so a building still under construction is already counted there too; a `GLAHole` (or
`Chem_`/`Demo_`/`Slth_GLAHole`) entry there is the rebuild hole a destroyed GLA building left,
not a building of its own. `losses`/`losses_since_last_observe`
are cumulative / since-your-last-look counters, each carrying all **six** keys
(`units_lost`, `buildings_lost`, `units_destroyed`, `buildings_destroyed`, `units_built`,
`buildings_built`). The engine sends its own `losses_since_last_observe`, reset whenever it
*processes* an observe — including one whose reply arrives after the 10 s control timeout or never
arrives, which would take its losses with it. So the MCP server replaces that field: it keeps, per
`match_id`, the cumulative `losses` of the last snapshot it actually **delivered** to the caller
(a `get_game_state` result or `wait`'s `state`), and delivers `losses_since_last_observe` =
current `losses` − that baseline, per key. The first delivery of a match has no baseline and
reports the match's cumulative `losses` (the engine's counters start at 0 on map load). A call
that delivers no snapshot — cancelled by the client (the SDK discards the result), failed or timed
out on the control channel, answered `ready:false` or with an error reply, an interrupted `wait`,
or `list_regions` — moves nothing, so the next delivered snapshot covers its losses: the deltas the
caller sees always sum to the cumulative `losses`. A stale reply delivered after a newer one of the
same match (two concurrent calls finishing out of order) is clamped at 0 per key and never lowers
the baseline, so nothing is negative or reported twice. `match_id` is set by the bridge on every
map load (shell map included) to max(previous + 1, wall-clock seconds) and sent on **every**
observe reply, the `ready:false` ones too. It keeps increasing across a page reload as well (the
reload restarts the engine while the MCP server lives on), assuming the wall clock does not step
backwards between reloads, so a change means a new match started, with its own counters: losses
of the old match that were never delivered are not carried into it. A snapshot without an integer
`match_id` (an older engine) is treated as one match, restarted when a counter goes down. `match`
is derived from the engine's `VictoryConditions`:
`ongoing`/`won`/`lost`. `lost` is reliable in a 1v1 match; with 3+ sides the engine only declares a
result once one alliance remains. `speed` (finding D) is `1.00` unless `-slowmo`/`-bridge` is
active AND `-slowmofps` is below real time, in which case it is `m_wasmSlowmoFps/30`. The engine's
`army.teams` is a fixed placeholder (`[]`) and is dropped from the snapshot the MCP server returns.
`map.regions` is likewise trimmed to only the semantic aliases (`my_base`, `enemy_start_N`, `start_N`; `map.alias_owners` is kept); the
full raw waypoint/trigger list is served by the `list_regions` tool instead (§5). This slimming
happens in the MCP server (`tools/mcp-general/view.mjs`), not the engine; the wire reply above is
unchanged.

**`changes` and `alerts`.** Every ready snapshot returned by `get_game_state` and `wait`'s `state`
also carries `changes` and `alerts`, computed server-side (`tools/mcp-general/changes.mjs`) from
two raw snapshots of the same match — this is the answer to "what happened since I last looked".
`changes` is `{"first_look": true}` when there is no previous snapshot to diff against, or the
previous one belongs to a different `match_id` (a new match started); otherwise it is an object
holding only the non-empty keys among `structures_started`, `structures_completed`,
`structures_lost`, `structures_rebuilding`, `units_new`, `units_gone`, `enemy_seen` (each `{<template>: <count>}`), and
`{}` when nothing changed. `structures_started`/`structures_lost` are the increase/decrease of
`structures[t]`, or the build plan's evidence when that is higher: per template (only when both
snapshots list the same number of entries for it; `set_build_priorities` only reorders, so this
is a defensive guard), entries are counted as finished, scaffold (`built`, `under_construction`) or
unbuilt, order-independently; a drop in finished or a rise in unbuilt entries is a loss, a rise in
scaffolds or a drop in unbuilt entries is a start, and each takes the larger of the two bounds. So a
Power Plant destroyed and another started in the same interval — `structures[t]` unchanged — shows
as both lost and started. A GLA rebuild hole (`rebuilding:true`) is counted apart from scaffolds,
and no step of a GLA rebuild reads as a start. The engine's sequence: the building dies and leaves
a hole; `processBaseBuilding` re-points the entry at the hole (up to ~2 s later, so a snapshot can
catch the entry briefly unbuilt); ~20 s later the hole's worker places the rebuild scaffold while
the entry stays on the hole; when the rebuild finishes the hole goes and the entry is finished
again. `changes` reports these as: loss → `structures_lost` (+ `structures_rebuilding[t]`, rendered
"rebuilding X", once the entry is on the hole; an unbuilt entry moving to the hole is rebuilding,
not started); scaffold placed → nothing; rebuild finished → `structures_completed`. For any
template with a hole in either snapshot the `structures[t]` count is ignored (the plan's evidence
still counts), so the rebuild scaffold appearing, or being killed with the hole still standing, is
neither a start nor a second structure loss (the engine's own `losses_since_last_observe`
`buildings_lost` counter does still count a killed scaffold). The hole structure itself (`GLAHole`,
`Chem_`/`Demo_`/`Slth_` variants) never counts as started or lost, and a hole destroyed before it
finishes (entry back to unbuilt) is not a second loss; `structures_completed` counts, per `build_plan` template, how many more entries
are finished (`built && under_construction !== true`) in the new snapshot than in the old one —
order-independent, so a `set_build_priorities` reorder between the two snapshots never misses or
misattributes a completion, and only templates present in both snapshots' build lists are
considered; `units_new`/`units_gone` are the increase/decrease of `army.by_type[t]`;
`enemy_seen[t]` is the increase, summed over every enemy player's `last_seen.army_seen` and
`.structures_seen`, of the count for `t` (a newly-seen type counts fully). The baseline is the
last snapshot actually **delivered** to the caller — a call the MCP client cancelled, a failed
call, an error or not-ready reply, an interrupted or not-ready `wait`, and `list_regions` never move
it, since the caller never saw a snapshot from them. The loss baseline above follows the same rule.

`alerts` is a list of factual conditions on the current snapshot alone, in this fixed order when
they apply: `under_attack` (`self.under_attack === true`), `power_negative`
(`self.power.surplus < 0`), `cash_unspent` (`self.cash >= 3000` and nothing is producing or
under construction — `production` is empty and no `build_plan` entry has `under_construction:
true`), `match_over` (`match` is `won` or `lost`), `economy_stalled` (`economy.supply_collectors
=== 0` and `economy.income_per_min === 0`; never fires when the snapshot has no `economy` section),
and `no_builders` (`army.by_type` exists and has no key matching `/Dozer|Worker/` — China/USA
dozers are `…VehicleDozer`, GLA workers `GLAInfantryWorker`; never fires when `army.by_type` is
absent). Alerts are facts, never advice: the model still decides what, if anything, to do about
them.

## 6. The wire protocol

One WebSocket, `ws://127.0.0.1:PORT/control`, text frames, one JSON object each.

```
Node → browser → engine     {"id": 7, "op": "attack", "args": {"target_region": "Waypoint 12"}}
engine → browser → Node     {"id": 7, "result": {"accepted": true, "effect": "units_ordered", "teams_committed": 4, "target": "Waypoint 12"}}
```

Rules the code depends on:

- **`id` and `op` come first on the wire.** The engine's JSON reader is a hand-rolled scanner with
  first-match-wins; keeping them ahead of `args` means a nested key called `id` or `op` inside the
  arguments can never shadow the real ones. `control-channel.mjs` guarantees the order.
- **`args` are read scope-aware.** The engine brace-matches the `args` object and reads keys only
  inside it.
- **Arguments are validated first.** The MCP server checks every call against the tool's JSON
  Schema (`validate.mjs`) and refuses a bad one with `isError` before anything is sent: an
  unknown enum value, 13 build items, `wait({seconds:"soon"})` never reach the game.
- **Size limit 8191 bytes** per request. `control.js` answers anything larger with
  `{accepted:false, reason:"request too large (...)"}` itself; the engine never sees it. On the
  Node side a WebSocket frame whose header claims more than 1 MiB (`WS_MAX_FRAME`,
  `web-mp/ws-frame.mjs`) drops the connection before a byte of it is buffered. Both `/mqtt` and
  `/control` share that one framing module.
- **One request per rendered frame** is drained. Replies are asynchronous; the channel matches
  them by `id`. Unknown or late ids are dropped.
- **Failure modes are explicit.** No tab connected → `send()` rejects immediately (`no browser
  connected`). Tab gone mid-flight → every pending request rejects (`browser disconnected`). No
  reply in 10 s → `reply timeout`. An op that throws inside the engine → `{accepted:false,
  reason:"exception in bridge op"}` plus a `[BRIDGE] exception in op` line on stderr; for
  `observe` the MCP server renders it `REFUSED: <reason>` and never as a snapshot. The MCP
  server turns a `reply timeout` and `no browser connected` into a plain-language `isError`
  explanation (what it can mean, when to retry or stop), keeping the raw message in parentheses
  ([§12](#12-troubleshooting)). A timed-out observe the engine did process still loses no
  casualties: the server derives every delivered loss delta from the cumulative counters (§5).
- **Binding.** The engine binds the bridge to a player lazily, in `tick()`, once a player owns
  both a build list and production teams. Under `-bridge` it also requires the recorded faction
  (China) so it cannot pick the opponent. Until bound, `observe` answers `{"ready":false,
  "reason":"bridge player not bound yet","frame":N,"match_id":M}`, `build_now`/`train_now` refuse
  with `bridge player not bound yet`, and the other write-ops fall back to the first player that
  owns a build list / production teams / attack-role units. The binding resets on every map load.

## 7. Human-via-chat mode

`tools/mcp-general/nl-translator.mjs` turns a sentence into tool calls and runs them through the
**same** dispatch path the MCP tools use:

```js
import { runChatCommand } from './tools/mcp-general/nl-translator.mjs';
const { calls, results } = await runChatCommand('secure power and supply, then push their base', {
  dispatch: (name, args) => mcpDispatch(name, args),   // your handler: same one the MCP server uses
});
```

It uses Claude's native tool calling with the exact `tools.mjs` schemas (`tool_choice: any`), so
the output is already valid tool input and one sentence may yield several calls. Needs
`ANTHROPIC_API_KEY`; the model is a parameter (`model:`). The in-browser chat box that was planned
to sit on top of this is not built; the translator is tested with an injected client
(`test/nl-translator.test.mjs`).

## 8. Telemetry

Each `tools/call` is an OpenTelemetry span (`tool.call <name>`, attributes `tool.name`, `actor`,
`tool.result`, `tool.accepted`, `warning`), child of a per-match `match` span. The default exporter
appends NDJSON to `$OTEL_FILE` (default `./mcp-general.otel.ndjson`) — no collector needed:

```bash
jq -c 'select(.name|startswith("tool.call")) | {name, ok: .attributes["tool.result"], accepted: .attributes["tool.accepted"]}' mcp-general.otel.ndjson
```

`OTEL_DISABLE=1` turns it off. `otel-collector.yaml` is a ready config for anyone who prefers the
OTLP → collector → file pipeline instead. Known gap: the `match` root span is never ended, so it is
never written — child spans reference a parent that is not in the file ([§13](#13-known-limitations-and-open-items)).

## 9. What it costs a normal game

Everything the feature adds to a launch **without** `-control`/`-bridge`, exhaustively:

| Where | What runs | Cost |
|---|---|---|
| `GameLogic::tryStartNewGame` | `if (TheGlobalData->m_wasmControlBridge)` — false, skips creating the bridge | one Bool test per map load |
| `wasm_engine_frame` | `if (TheControlBridge)` — NULL, skips the tick | one pointer test per frame |
| `GameEngine::init`, `-file` path | `if (TheGlobalData->m_wasmBridgeSkirmish)` ×3 — false: **slot 0 is the human**, no faction recorded, no log line; `if (m_wasmSlowmoSkirmish)` — false | four Bool tests once at boot |
| `CommandLine.cpp` | four new entries in the parameter table (`-control`, `-bridge`, `-slowmo`, `-slowmofps`), matched only if present on the command line | nothing |
| `GlobalData` | four new fields, initialised in the constructor; not part of any xfer/CRC/save path | 16 bytes |
| `ControlBridge.cpp` linked in | one global pointer initialised to NULL; no static constructors | nothing |
| `web/game-html.mjs` | `logTags` and `controlChannel` default off; the default page is byte-identical to before | nothing |
| `scripts/serve-game.mjs` | `bridgeOn` false: no `control.js` tag, no `/control` upgrade handler, `control` export is `null`, the only upgrade path is `/mqtt` as before | nothing |
| `scripts/build-static.mjs` | copies `netbridge.js`, `signaling.js`, `lobby.js` only — `control.js` is never exported | nothing |
| `web-mp/local-broker.mjs` | standalone (`broker-server.mjs`) keeps its old behaviour of closing foreign upgrades; only `serve-game` passes `shared:true`. Its RFC 6455 framing moved to `web-mp/ws-frame.mjs` unchanged, plus a 1 MiB frame cap the MQTT traffic (a few hundred bytes) never approaches | nothing |
| multiplayer, even **with** `-control` | the bridge is created inert (`init(FALSE)`) for a LAN/Internet game and `tick()` returns at once | one Bool test per frame |

Verified 2026-09-24 by probing a plain `node scripts/serve-game.mjs`: `/control` closed in 5 ms,
`/mqtt` accepted, the served page contains no `control.js`; and by a 90 s headless boot with no
flags: zero `[BRIDGE]` lines, no errors.

## 10. Testing

```bash
# once per checkout
git submodule update --init engine/GeneralsX   # not --recursive: the engine's nested submodules are unused here
(cd web-runtime && npm ci && npx playwright install chromium)
(cd tools/mcp-general && npm ci)

# fast, no game or browser needed (also run by scripts/ci.sh's fast path): the engine-free unit suite
(cd tools/mcp-general && node --test $(ls test/*.test.mjs | grep -v -e wire -e e2e))

# live: boots the real game headless on the real GPU, most 1-3 min, some longer (see below)
node tools/mcp-general/test/ready.wire.test.mjs               # ready:false before the bind, ready:true after (-control)
node tools/mcp-general/test/observe.wire.test.mjs             # observe round-trip          (-control)
node tools/mcp-general/test/set-build-list.wire.test.mjs      # reorders the AI build list  (-control)
node tools/mcp-general/test/set-team-priorities.wire.test.mjs # reprioritises team protos   (-control)
node tools/mcp-general/test/attack.wire.test.mjs              # attack into fog warns       (-control -aidifficulty hard -slowmofps 30)
node tools/mcp-general/test/scout.wire.test.mjs               # one unit moves out          (-control -aidifficulty hard -slowmofps 30)
node tools/mcp-general/test/bridge-player.wire.test.mjs       # binds the China AI, not human (-bridge -aidifficulty hard -slowmofps 30)
node tools/mcp-general/test/opponent.wire.test.mjs            # a real fighting opponent exists (-bridge -aidifficulty hard -slowmofps 30)
node tools/mcp-general/test/build-now.wire.test.mjs           # build_now accepted or refused, either proven by build_plan read-back (-bridge)
node tools/mcp-general/test/build-plan.wire.test.mjs          # build_plan entry shape; an accepted build_now flips exactly its entry to queued (-bridge -aidifficulty hard -slowmofps 30)
node tools/mcp-general/test/train-now.wire.test.mjs           # train_now refused names why; accepted -> team_queue gains {team, priority:true} (causal), army+production rise (-bridge -aidifficulty hard)
node tools/mcp-general/test/production.wire.test.mjs          # production reflects the factory queue (-bridge)
node tools/mcp-general/test/regions.wire.test.mjs             # my_base / enemy_start_N resolve and echo; alias_owners are ours/enemies (-bridge)
node tools/mcp-general/test/regions-4start.wire.test.mjs      # 4-start map, 2 players: my_base, enemy_start_1, start_3, start_4 (-bridge)
node tools/mcp-general/test/combat-awareness.wire.test.mjs    # under_attack/threats_near_me/losses are real (-bridge, up to ~12 min)
node tools/mcp-general/test/match-state.wire.test.mjs         # match: ongoing/won/lost against real structures (-bridge, up to ~20 min; may SKIP)
node tools/mcp-general/test/lifecycle.wire.test.mjs           # the MCP server exits when its client goes away (needs the Debug build; spawns with -control)
node tools/mcp-general/test/e2e.scripted.test.mjs             # MCP client → server → game, full loop
EXTRA=-bridge node tools/mcp-general/test/e2e.scripted.test.mjs
```

| Unit suite | Guards |
|---|---|
| `tools-list` | `tools/list` returns the nine tools with valid schemas and `annotations`; `attack` has no `commit` |
| `tools-forward` | each tool forwards the right `op`/`args`; `wait` polls `observe` until the game clock advances; a result is a plain-text report block plus a JSON block, with no `structuredContent` |
| `view` | the slimmed snapshot: `map.regions` keeps only the aliases, `build_plan` keeps unfinished entries plus finished-but-`queued` ones (+ `build_plan_done`), `army.teams` dropped, input not mutated |
| `render-safe` | a bridge error reply (`accepted:false`, no `ready`) through `list_regions` still returns a normal two-block result, not a crash; through `get_game_state` and `wait` it renders `REFUSED`, gets no `changes` and moves no baseline |
| `changes` | `changes` (first look, started/completed/lost, units, enemy seen; a same-type loss and start in one interval both reported from the build plan) and the six `alerts`, in order |
| `report` | the report block for every tool: snapshot lines, the one `totals:` clause for our own lost/destroyed counts, not-ready, error replies (`REFUSED`) for `list_regions`, `get_game_state` and `wait`, never a made-up snapshot headline, every `wait` outcome, refusals with `REFUSED` and a retry hint |
| `control-error` | a reply timeout and "no browser connected" come back as an explained `isError` text; other channel errors keep the plain shape |
| `control-channel` | the Node WS handshake, framing and id matching against a mock tab |
| `coexist` | `/mqtt` and `/control` on one server: neither handler kills the other's socket |
| `disconnect` | a tab closing mid-request rejects at once, not after the 10 s timeout |
| `control-poll` | `control.js` copies a fitting request; answers an oversized one with an error |
| `telemetry` | one span per tool call, attributes present; the NDJSON file carries integer unix-nano times and `durationMs` |
| `nl-translator` | a sentence becomes valid tool calls (injected Anthropic client) |
| `validate` | every schema rule in `tools.mjs` is enforced; an invalid call is `isError` and never reaches the channel; an invalid `wait` does not sleep |
| `ws-frame` | a frame header over 1 MiB is refused before buffering; both `/control` and `/mqtt` drop such a client |
| `wait-not-ready` | `wait` polls through a frameless `ready:false` observe instead of crashing on it |
| `wait-interrupt` | a `match_id` change or `ready:false` mid-wait interrupts it; delivered loss deltas come from the cumulative counters, so cancelled, failed and timed-out calls (the engine counted the observe, the reply was lost) lose nothing, not-ready replies move no baseline, a new match (a page reload included) starts from its own counters, and an out-of-order stale reply never goes negative |

The wire tests set `EXTRA` through `test/lib/bridge-extra.mjs`, which **adds** `-control` to
whatever you export rather than replacing it: `EXTRA='-aidifficulty hard' node …/attack.wire.test.mjs`
still has a bridge. The tests wait for the engine's `[BRIDGE]` console lines, which `serve-game`
lets through the stderr filter only under the flags — another reason `-control` is required.
`attack.wire.test.mjs`, `scout.wire.test.mjs`, `bridge-player.wire.test.mjs` and
`opponent.wire.test.mjs` boot with `-aidifficulty hard -slowmofps 30` (a fighting-but-not-broken
AI at full logic speed), not `-stress`: `-stress`'s Brutal AI + huge cash aborts the engine around
logic frame 315 ([`OPEN-ITEMS.md` §HEAP](OPEN-ITEMS.md)), which made these tests crash or flake.

Read [`HARNESS-TRAPS.md`](HARNESS-TRAPS.md) before adding a test here. The oracles in these tests
were chosen so the wrong state cannot produce them: `applied_order` and `active_teams` are read
back from the mutated engine structures, not echoed from the request.

## 11. Security model

Same posture as [`SECURITY-MP.md`](SECURITY-MP.md): a **local development feature**, not a
service.

- `/control` has **no authentication and no Origin check**. It binds to `127.0.0.1` by default;
  with `HOST=0.0.0.0` (documented for LAN multiplayer testing) anything on the LAN, or any web
  page you visit that opens `ws://127.0.0.1:PORT/control`, can take the channel and forge
  observations. Do not combine `HOST=0.0.0.0` with `-control`/`-bridge` on a network you do not
  trust.
- The channel is **single-owner**: the most recent tab to connect receives the commands. A second
  tab silently takes over.
- The engine reads only through the game's own interfaces: everything the bridge writes (build
  list order, team priorities, one attack-move order, one move order) a player could do through
  the UI, and `observe` is fogged the same way the minimap is. There is no path from a request to
  memory, files or the network beyond the reply.
- `args` are validated against the JSON Schemas by the MCP layer (`validate.mjs`), and again
  structurally by the engine's scoped reader; over-size requests are rejected before reaching the
  engine, and a WebSocket frame claiming more than 1 MiB drops the connection unbuffered. A reply
  that is valid JSON but not an object (`null`, a number) is ignored rather than crashing the
  server.
- A multiplayer match never has an active bridge, so a bot cannot desync a LAN game
  ([§3](#3-engine-flags)).

## 12. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `[mcp-general] fatal: EXTRA must contain -bridge (or -control)` | `EXTRA` unset, or `EXTRA=bridge` without the dash | `EXTRA=-bridge` |
| Every tool call: `No game tab is connected. Ask the user to open or reload the game page. (control channel: no browser connected)` | No tab open at the printed URL, or the tab was opened before the server started | Open/reload `http://127.0.0.1:PORT/` |
| Every tool call: `The game tab is connected but the game did not answer within 10 s. The match may still be loading, may have ended (game-over screen), or the game may have stalled. … (control channel: reply timeout (id=…, op=…))` | The match is not up yet (still loading); you started a game from the menu without `-file` and the bridge has nothing to bind to; or the game stopped answering mid-match (seen once, headless run 1 on 2026-09-28, tab alive, cause unknown — [§13](#13-known-limitations-and-open-items)) | At start: wait for `[BRIDGE] bound bridge player` on stderr; use `MAP=`. Mid-match and lasting a minute or more: look at the tab (game-over screen? frozen?); the message tells the model to stop and tell you |
| Tool call: `control channel error: control channel: browser disconnected (id=…)` | The tab closed or reloaded while the call was in flight | Reopen/reload the tab; a reload restarts the match |
| `get_game_state` returns `{"ready":false,...}` | Called before the bridge binds a player | `wait` and look again; the model should treat `ready:false` as "not started yet", not an error |
| `set_team_priorities` → `no requested units matched any team` | The AI has no production team yet containing that role (early game), or you asked for `raptor_jet` as GLA | `wait`, then retry; check the role table in [§5](#5-the-nine-tools) |
| `[BRIDGE] inactive: multiplayer match` and every op times out | You started a LAN/Internet game; the bridge refuses to touch lockstep state | Play a `-file` skirmish |
| `invalid arguments for <tool>: ...` | The call broke the tool's schema | The message names the field and rule; fix the call |
| `attack` → `no attack-role teams available` | The AI has not built combat units yet | `wait`, then retry; check `army.by_type` |
| `unknown region` | Name not in `map.regions` (they are case-sensitive) | Use an alias from `map.regions` or a name from `list_regions` |
| After a restart of the MCP server every call fails until reload | `control.js` never reconnects | Reload the tab (restarts the match) |
| Two tabs open, wrong one responds | Single-owner channel | Close the other tab, reload the one you want |
| `[BRIDGE]` lines never appear in the console | `EXTRA` lacks `-control`/`-bridge`, so the server does not forward them | Add the flag |
| `Aborted(... corrupted its heap memory area (address zero))` after ~5 min under `-stress` | Pre-existing engine bug, not this feature ([`OPEN-ITEMS.md` §HEAP](OPEN-ITEMS.md)) | Run without `-stress` |

## 13. Known limitations and open items

Tracked in [`OPEN-ITEMS.md` §LG](OPEN-ITEMS.md); summarised:

**Closed by the v2 plan** (`2026-09-24-llm-general-v2`): observe before bind now answers
`{"ready":false,...}` instead of reading player 0; `under_attack`/`last_attacked_seconds_ago`/
`attackers_this_match`, `losses`/`losses_since_last_observe`, `threats_near_me`, `production` and `match`
are real, not placeholders; regions gained the `my_base`/`enemy_start_N` semantic aliases;
`build_now`/`train_now` give a direct "do this now" path beside the priority nudge; `wait` counts
game time (not wall time) and returns the final snapshot; `-slowmofps` makes the slow-mo rate
configurable; the MCP server now exits with its client instead of orphaning the port; the fixed
`army.teams` placeholder (`[]`) was never a real per-team roster, so it was dropped from the
snapshot entirely — `active_teams` (from `set_team_priorities`) and `team_queue` (from
`train_now`) are the real read-backs for army composition.

**Still open:**

- **Single-tab channel**, no reconnect, no auth on `/control` — see [§11](#11-security-model).
- **The `match` telemetry span never ends**, so it is never exported.
- **`-bridge` records China for the session**; a later menu-started match without a China AI will
  not bind.
- **Bridge AI Easy vs opponent Medium** by default.
- **`speed`** reflects the real `-slowmofps` rate now ([§5](#5-the-nine-tools)).
- **Regions below the semantic aliases are raw waypoint names.** Unit and structure names are
  roles resolved per faction ([§5](#5-the-nine-tools)); the mapping is keyword-based, so a mod
  with renamed templates falls back to substring matching.
- **No in-browser chat UI**; the translator is a library.
- **A human cannot be the bridge player**: the knobs are `AISkirmishPlayer`'s. `-control` lets the
  bot steer the AI in a human-vs-AI match, which is the closest thing. Under `-bridge` there is
  currently no usable spectator seat either — you are watching the AI opponent's view, not a
  neutral camera; a proper spectator overlay is planned.
- **Terminal states are proven live, on a small sample.** `lost` (headless run 2, 2026-09-28) and
  `won` (run 4, same day) both flipped `match` and the model stopped on its own. That is one loss
  and one win on one map against a Medium AI; in run 1 the game stopped answering while China was
  winning, before `match` flipped, and the cause is unknown.
- **After the end the engine leaves the match and answers nothing.** The server remembers the last `match` value and
  says the match is over; `wait` returns at once with `match_over:true`.
- **The game can stop answering mid-match** (headless run 1: every call a reply timeout from ~9
  wall-minutes in, tab alive, no console error). Cause unknown; the timeout error now tells the
  model what that can mean and when to give up.
- **Orders to units already on the way** (headless run 2): it is not known whether `attack my_base` recalls
  units still moving toward an earlier `attack` target.
- ~~**`enemy_start_N` is not checked** against an empty or allied start position.~~ Fixed:
  `enemy_start_N` exists only for enemy players' starts; others are `start_N` (§5 Regions).
- **`attack` orders every combat unit**, busy ones included, except the `keep_home` nearest the base.
  There is no "only this group" yet; that belongs to multi-agent group control.

## 14. File map

```
tools/mcp-general/
  mcp-server.mjs            MCP server; boots serve-game in-process; one op per tools/call
  tools.mjs                 the nine tool definitions (schemas, annotations, bridge op)
  validate.mjs              JSON-Schema subset validator the server runs on every call
  view.mjs                  slims the snapshot (alias-only map.regions, unfinished build_plan, no army.teams)
  changes.mjs               `changes` since the last delivered snapshot, and the six `alerts`
  report.mjs                the plain-text report block of every result
  control-channel.mjs       Node side of /control (framing from web-mp/ws-frame.mjs)
  nl-translator.mjs         sentence → tool calls via Claude tool-use, same dispatch path
  telemetry.mjs             FileSpanExporter + initTelemetry (NDJSON, no collector)
  otel-collector.yaml       optional OTLP collector config
  prompts/general-system.md the playing model's system prompt
  AGENT.md                  the server's own README (MCP client setup)
  test/                     the engine-free unit suite, plus *.wire.test.mjs (need a built engine) and
                             the scripted E2E; lib/ (bridge-extra, game-harness, result)
web-mp/control.js           browser side: window.gxControl, the WS, the inbox, size guard
web-mp/ws-frame.mjs         RFC 6455 server framing shared by /mqtt and /control; 1 MiB frame cap
web/game-html.mjs           logTags / controlChannel page options (dev server only)
scripts/serve-game.mjs      opens /control and loads control.js only under -control/-bridge
engine/GeneralsX/GeneralsMD/Code/GameEngine/
  Include/GameLogic/ControlBridge.h, Source/GameLogic/ControlBridge.cpp
                            the bridge: init (regions), tick (drain + bind), observe, apply
  Source/Common/CommandLine.cpp        -control, -bridge, -slowmo, -slowmofps
  Source/Common/GameEngine.cpp         -file bootstrap slot setup; per-frame tick call
  Source/GameLogic/System/GameLogic.cpp  bridge creation at map load; inert for multiplayer
   (earlier spec, plan and implementation log; not part of this tree)
```
