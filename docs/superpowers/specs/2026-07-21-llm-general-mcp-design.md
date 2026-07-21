# Design: "Claude plays Zero Hour" — an MCP-controlled LLM general

**Date:** 2026-07-21
**Status:** Design — approved for planning
**Author:** Fadi Labib
**Scope:** Command & Conquer: Generals Zero Hour running under dx8wasm (WASM/WebGL2), driven by an external MCP-connected agent.

## 1. Goal

Let any MCP-capable agent (Claude Code, Claude Desktop, a custom harness, or a
different model entirely) **play a full skirmish of Zero Hour as a strategist**,
which you watch live in a browser tab. "Multiple strategies" is a first-class
outcome: a strategy is just a different agent / prompt / model pointed at the
same tool surface — no engine change required to swap brains.

**v1 definition of done:** open a browser tab → a skirmish auto-starts → you
watch an MCP agent play a complete slow-motion macro game (economy → army →
attack) against the built-in AI, using six tools.

### Non-goals (v1)

- Unit-level micro (dodging, focus-fire). The agent is a general, not a player's
  hands — the engine's proven executor handles tactics.
- Determinism / reproducible benchmarking. v1 runs real-time slow-mo, which is
  non-deterministic by design. A deterministic "agent-clocked" mode is a
  documented v2 option, not v1.
- Agent-vs-agent matches. The architecture supports it (two bridge-controlled
  players); shipping/tuning it is v2.
- Generals' powers, defensive posture, superweapon targeting — v2 tools.

## 2. The core constraint (why the design looks like this)

An RTS logic loop runs at ~30 frames/sec; an LLM round-trip is 1–5 s. The agent
**cannot** micro — by the time it reacts, the moment is gone. Every workable
"LLM plays an RTS" design resolves this the same way: the LLM is a **strategist
on a slow tick**, and something fast is its "hands."

Two decisions follow from this and were made during brainstorming:

- **Division of labor:** LLM sets high-level goals; the game's existing
  `AISkirmishPlayer` (original EA code, GPL-3, shipped and battle-tested) is the
  fast executor. The LLM steers the knobs this executor already consumes.
- **Clock:** real-time **slow-mo** (e.g. 0.25×). The game never fully stops, so
  it feels live and watchable, but runs slow enough that a 1–3 s thinking loop
  keeps up. Accepted tradeoff: non-determinism.

## 3. Architecture — four decoupled layers

```
┌─────────────┐   MCP tools    ┌──────────────┐   WebSocket    ┌────────────────────┐
│   Agent     │ ─────────────► │  MCP server  │ ─────────────► │  Game (WASM tab)   │
│ (Claude,    │ ◄───────────── │  (Node/TS)   │ ◄───────────── │  Zero Hour +       │
│  any model) │  tool results  │  "the API"   │  state/events  │  control bridge    │
└─────────────┘                └──────────────┘                └────────────────────┘
   the brain                    protocol adapter                 world + fast hands
```

| Layer | New? | Responsibility | Must NOT |
|---|---|---|---|
| **Agent** | no (external) | The brain / strategy. Swapping it swaps the strategy. | — |
| **MCP server** (`tools/mcp-general/`, Node/TS) | **yes** | Declare typed tools; translate each call into one WS message; return results. | Contain any game logic. |
| **Control bridge** (engine C++/JS module) | **yes** | Serialize a fog-limited observation; apply commands via `AISkirmishPlayer` knobs + raw `GameMessage`s; expose a JSON protocol over WS. | Leak un-fogged state; embed strategy. |
| **Game** | no (exists) | The world + the fast hands (`AISkirmishPlayer`). | — |

**Design rationale — keep the MCP server logic-free:** the *control bridge* is
the reusable asset. Once it exists, the same bridge can be driven by a headless
test harness, a scripted baseline, or a second agent (agent-vs-agent) — none of
which involve MCP. MCP is merely one client of the bridge.

### Isolation / boundaries (each unit independently understandable)

- **Control bridge** — *does:* observe + apply for one player. *Used via:* a
  JSON-over-WS protocol (`{op:"observe"}` → state; `{op:"apply", cmd:...}` →
  ack). *Depends on:* `Player`, `Team`, `AISkirmishPlayer`, `PartitionManager`,
  `MessageStream`. Testable headless without any MCP or agent.
- **MCP server** — *does:* expose tools, relay to WS. *Used via:* MCP stdio/SSE.
  *Depends on:* the bridge's WS protocol only. Testable with a mock WS.
- **Agent** — *does:* sense→think→act. *Used via:* MCP client config + system
  prompt. *Depends on:* the MCP server's tool schema only.

## 4. What the agent can observe — `get_game_state`

One compact JSON per call. Aggregates and named regions only (never per-unit
dumps) so a 200-unit battle stays ~30 lines and each turn is cheap/fast.

```jsonc
{
  "frame": 5400, "speed": 0.25, "match": "ongoing",
  "self": {
    "faction": "USA", "cash": 3200,
    "power": { "produced": 12, "consumed": 9, "surplus": 3 },
    "under_attack": true, "attack_location": "my_base_east"
  },
  "economy": { "supply_collectors": 4, "active_supply_docks": 2, "income_per_min": 1400 },
  "structures": { "command_center": 1, "power_plant": 3, "barracks": 1,
                  "war_factory": 2, "supply_center": 2, "defenses": 3,
                  "superweapon": { "type": "particle_cannon", "charge_pct": 78 } },
  "army": { "total": 22,
            "by_type": { "crusader_tank": 8, "ranger": 10, "humvee": 4 },
            "teams": [ {"id":"t1","role":"attack","size":12,"status":"idle","near":"center_choke"},
                       {"id":"t2","role":"defense","size":10,"status":"engaged","near":"my_base"} ] },
  "production": [ {"building":"war_factory","item":"crusader_tank","progress_pct":40} ],
  "enemy": {
    "player": 2, "faction": "China",
    "last_seen": { "base": "north", "structures_seen": {"war_factory":2,"nuke_silo":1},
                   "army_seen": {"battlemaster_tank": "~15"}, "seen_ago_sec": 30 },
    "threats_near_me": [ {"what":"tank_group","size":"~8","location":"my_base_east"} ]
  },
  "map": { "my_base":"south", "enemy_bases":["north"],
           "supply_points":["center","east_ridge"], "tech_buildings":["oil_derrick_west"],
           "chokepoints":["center_choke"] }
}
```

**Fog of war is enforced server-side.** Enemy info is read only through the
player's own visibility (`PartitionManager::getShroudStatusForPlayer(playerIndex)`),
the same query the human UI uses. The agent cannot see unscouted enemies; intel
must be earned via `scout`.

## 5. What the agent can do — MCP tools

| Tool | v1 | What it does | Maps to |
|------|----|--------------|---------|
| `get_game_state` | ✅ | Return the fog-limited observation | bridge read |
| `set_build_priorities` | ✅ | Choose/reorder which **structures** to build next | steers `BuildList` |
| `set_team_priorities` | ✅ | Choose which **unit squads** to train & at what priority | steers `TeamPrototype` priorities |
| `attack` | ✅ | Send team(s) / all offense at a target (enemy base, region, seen object) | `checkReadyTeams` + attack-move |
| `scout` | ✅ | Send a cheap unit to reveal a region (buys intel vs fog) | raw `GameMessage` |
| `wait` | ✅ | Pass time (let production/combat resolve) — a valid, first-class move | no-op tick |
| `defend` | v2 | Recall forces / set defensive posture | team recall + `buildAIBaseDefense` |
| `set_enemy_target` | v2 | Pick which enemy player to focus | `acquireEnemy` |
| `fire_superweapon` | v2 | Aim + fire a ready superweapon | `computeSuperweaponTarget` |

**Declarative, not imperative.** `set_build_priorities([power, war_factory,
war_factory])` states intent ("want this order"); the executor handles dozers,
placement, affordability. One call sets policy for 30+ frames — this is what
makes a slow thinking loop sufficient. `wait` matters: it lets the agent choose
to observe/mass instead of fiddling every turn, which plays better.

## 6. The agent loop (v1: config + prompt, not code)

Standard sense→think→act:

1. `get_game_state` → observation JSON.
2. Reason (system prompt frames it as an RTS general: prioritize economy early,
   scout before committing, mass before attacking, use `wait` deliberately).
3. Call 0–N action tools.
4. Repeat. Slow-mo gives the loop time; there is no push channel — the agent
   pulls state each cycle.

Deliverable: a documented MCP client config (Claude Code / Claude Desktop) + one
tuned system prompt. No bespoke agent code in v1.

## 7. Reuse inventory (verified 2026-07-21)

Already exists and is reused:

- **Browser ↔ local-process WS transport** — `web-mp/netbridge.js`,
  `local-broker.mjs`, `serve-game.mjs`, `WebUDP.cpp` (built for multiplayer).
- **Command injection** — `MessageStream::appendMessage(GameMessage)`, the exact
  path the human UI + network use.
- **Fast hands + knobs** — `AISkirmishPlayer` (EA, GPL-3) + `BuildList.h`,
  `Team.h` (`TeamPrototype`), `acquireEnemy`, `computeSuperweaponTarget`,
  `buildAIBaseDefense`.
- **Fog** — `PartitionManager::getShroudStatusForPlayer(playerIndex)`.
- **Attach AI to a slot** — `m_forceSkirmishAI` (`GameEngine.cpp:854`, "AI layer 1").
- **Headless + live harnesses** — `serve-game.mjs`, capture harness,
  `phase2.gpu.test.mjs`.

New work: control bridge (§3), slow-mo logic-rate knob (partly done via the
FPS-limiter work — needs a fractional logic-rate control), MCP server, agent
config+prompt, match bootstrap (reuse `forceSkirmishAI` + capture-harness map
select).

## 8. Primary risk & first spike

**`apply()` mutating AI knobs at runtime.** Build lists and team prototypes are
loaded from INI/map at start and normally mutated only internally. The plan must
**first de-risk** whether they can be safely mutated live.

- *Positive signal:* `adjustBuildList()` already performs live build-list
  mutation, so the seam is real.
- *Spike:* from the bridge, at runtime, reorder a player's build list and bump
  one team's priority; confirm the skirmish AI acts on the change within a few
  seconds with no CRC/desync fault. If safe → proceed. If not → fall back to
  driving those decisions purely via raw `GameMessage`s (the "thin executor"
  path), which is more work but avoids internal mutation.

## 9. Testing strategy

Each layer is independently testable (TDD, per repo convention — every feature
ships a runnable headless check):

- **Bridge `observe()`** — headless: start a scripted skirmish, snapshot the JSON
  at a known frame, assert fog hides an un-scouted enemy structure and reveals it
  after `scout`.
- **Bridge `apply()`** — headless: send `set_build_priorities`, assert the AI's
  next structure matches within N frames (the §8 spike, hardened into a test).
- **MCP server** — unit test each tool against a **mock WS**, asserting the exact
  bridge message emitted (no game needed).
- **End-to-end (v1 acceptance)** — scripted "agent" (fixed tool sequence, not an
  LLM) drives a full headless skirmish to a win/army-advantage threshold vs the
  built-in AI, proving the whole pipe. Then the real live-tab LLM run is the
  manual showcase.

## 10. Open questions (resolve during planning, not blocking)

- Exact WS message schema (`op`/`cmd` envelope) — settle in the plan.
- Where the MCP server process lives relative to `serve-game.mjs` (same process
  vs sidecar).
- Region vocabulary for the map (`north`, `center_choke`, …) — derive from map
  waypoints/areas or a small per-map table?
