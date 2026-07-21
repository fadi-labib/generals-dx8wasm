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

**v1 definition of done:** open a browser tab → a skirmish auto-starts → against
the built-in AI, a complete slow-motion macro game (economy → army → attack) can
be driven in **either** of two solo control modes (§11), using six tools:
1. **AI-autonomous** — an MCP agent free-runs the strategy (the "Claude plays
   Zero Hour" showcase); and
2. **Human-via-chat** — you issue natural-language commands in a chatbox that a
   thin NL→tool translator maps onto the same six tools.
Every match emits OpenTelemetry traces + metrics to a file-based collector (§12).

### Non-goals (v1)

- **Co-op mode** (AI and human commanding the same match with arbitration). The
  two *solo* modes ship in v1; co-op's conflict-resolution is fast-follow.
- Unit-level micro (dodging, focus-fire). The agent is a general, not a player's
  hands — the engine's proven executor handles tactics.
- Determinism / reproducible benchmarking. v1 runs real-time slow-mo, which is
  non-deterministic by design. A deterministic "agent-clocked" mode is a
  documented v2 option, not v1.
- Agent-vs-agent matches. The architecture supports it (two bridge-controlled
  players); shipping/tuning it is v2.
- Generals' powers, defensive posture, superweapon targeting — v2 tools.
- Live telemetry overlay — v1 is file-based OTel only (§12).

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

## 10. Resolved design decisions

Settled during brainstorming (2026-07-21):

- **Region vocabulary → auto-derived from map waypoints/areas.** Generals maps
  already define named waypoints and trigger areas; the bridge enumerates them to
  build the per-map `Region` enum. Zero hand-authoring, works on any map. Cryptic
  designer names are passed through as-is in v1 (an optional alias table is a v2
  nicety). This vocabulary is shared by observations, tool enums, *and* telemetry
  (§12), so events read in the agent's own spatial language.
- **Decision cadence → the strategist free-runs** (sense→think→act as fast as it
  decides), with game speed tuned so a 1–3 s loop keeps up. No server-side tick.
- **The strategist can be a human.** A chatbox is a first-class control path (see
  §11) — a human is also a slow strategist, so the same tool surface serves both.
- **Showcase client → both, staged.** v1 points an existing MCP client (Claude
  Code / Claude Desktop) at the server for the "Claude plays" demo; a custom
  Anthropic-SDK harness (Opus 4.8) stays open for agent-vs-agent and eval work.
- **Telemetry → file-based via OpenTelemetry** (see §12). No live overlay in v1.

## 11. Control modes (who emits the tool calls)

Because the human and the AI are the same *kind* of player — both slow
strategists issuing high-level intent — control is one path with a swappable
brain. The mode is selectable per match:

| Mode | Who decides | How it works |
|---|---|---|
| **AI autonomous** | the model | An MCP agent free-runs the loop (the "Claude plays Zero Hour" showcase). |
| **Human via chat** | you | A chatbox takes natural language ("mass tanks, push center"); a thin **NL→tool translator** (one LLM call) maps it to the same MCP tools. You are the strategist; no autonomous play. |
| **Co-op** | both, human wins ties | The AI plays autonomously *and* your chat commands are accepted; a human command takes **priority** over the AI's current intent (e.g. you seize the army while it runs economy). |

New component: the **NL translator** — a small module (lives with the MCP
server / chat client, not the engine) that turns a chat line into one or more
`tools/call` invocations against the existing surface. It adds no new engine or
bridge capability; it's just another producer of tool calls. Co-op arbitration
is deliberately simple in v1: a human-issued tool call supersedes the AI's
pending intent for the affected domain (build list, army, target) until the AI's
next cycle.

## 12. Telemetry (OpenTelemetry, file-based)

Instrument with the OTel SDK; export via OTLP to a **local collector configured
with a file exporter** (no live UI in v1). The MCP server is the primary emitter
because it already sees every tool call and result.

- **Traces.** One trace per match. A span per strategist decision cycle; child
  spans per `tools/call` carrying attributes: tool name, arguments, result,
  fog `warning`, and (co-op) which brain issued it (`actor: "ai" | "human"`).
- **Metrics.** The bridge samples per-player gauges each game-second: `cash`,
  `power_surplus`, `army_value`, `unit_count`, `structure_count`, plus counters
  for attacks launched / scouts / units lost. Tagged by `player` and `region`
  (the §10 waypoint names).
- **Match summary.** Root-span attributes: winner, duration, final army-value
  delta, strategy label (prompt/model/human). This is the row you compare across
  runs to answer "did this strategy beat that one?".

Comparing strategies = diffing two match traces with standard OTel tooling — no
bespoke telemetry schema to build or maintain.

## 13. Remaining open questions (resolve during planning, not blocking)

- Exact WS message schema (`op`/`cmd` envelope).
- MCP-server process location relative to `serve-game.mjs` (same process vs
  sidecar) — and where the NL translator + OTel exporter sit.
- Co-op arbitration edge cases (human and AI targeting different regions in the
  same cycle) — v1 rule is "human command wins for its domain"; refine if it
  feels wrong in practice.

---

## Appendix A — Full MCP tool reference (the agent-facing contract)

An MCP tool is exactly three things: a `name`, a `description` (natural language
the model reads to decide *when* to call it), and an `inputSchema` (JSON Schema
the server validates against). Each tool below lists all three plus its **result
shape** and the **bridge op** it compiles to. Schemas use `additionalProperties:
false` so a malformed call is rejected by the server, not the sim.

Shared enum — `Region` (v1): a closed set derived per-map from waypoints/areas
(see §10). Example set for a 2-player map:
`["my_base","enemy_base_north","center","center_choke","east_ridge","oil_derrick_west"]`.

### A.1 `get_game_state` — observe (read-only)

- **description:** "Return a fog-limited snapshot of the current game: your
  economy, structures, army, production, and only the enemy units/structures you
  have actually scouted. Call this at the start of every decision cycle."
- **inputSchema:** `{ "type":"object", "properties":{}, "additionalProperties":false }`
  (no args — always reports the caller's own player).
- **result:** the §4 observation JSON (returned as the tool result's text
  content, one JSON object).
- **bridge op:** `{ "op":"observe" }` → bridge serializes Player/Team/production
  + `PartitionManager` fog → JSON.
- **side effects:** none. Safe to call repeatedly.

### A.2 `set_build_priorities` — macro: structures

- **description:** "Set the ordered list of structures to build next. The
  executor constructs them in this order as resources allow. Replaces the current
  plan. Use to tech up, expand economy, or add production/defense."
- **inputSchema:**
  ```json
  { "type":"object",
    "properties":{
      "order":{ "type":"array",
        "items":{ "type":"string",
          "enum":["power_plant","supply_center","barracks","war_factory",
                  "airfield","defense_turret","superweapon"] },
        "minItems":1, "maxItems":12 } },
    "required":["order"], "additionalProperties":false }
  ```
- **result:** `{ "accepted":true, "applied_order":[...] }` (echoes the list the
  bridge installed, after dropping items the faction can't build — so the agent
  sees what actually took).
- **bridge op:** `{ "op":"set_build_list", "order":[...] }` → mutates the
  `BuildList` (the §8 spike gates this).

### A.3 `set_team_priorities` — macro: army

- **description:** "Set which unit squads to train and their relative priority
  (higher = built first). The executor trains the highest-priority affordable
  team, replacing losses by priority. Use to compose your army."
- **inputSchema:**
  ```json
  { "type":"object",
    "properties":{
      "teams":{ "type":"array",
        "items":{ "type":"object",
          "properties":{
            "unit":{ "type":"string",
              "enum":["ranger","missile_defender","crusader_tank","humvee",
                      "tomahawk","raptor_jet"] },
            "priority":{ "type":"integer","minimum":1,"maximum":10 },
            "count":{ "type":"integer","minimum":1,"maximum":20 } },
          "required":["unit","priority"], "additionalProperties":false },
        "minItems":1, "maxItems":8 } },
    "required":["teams"], "additionalProperties":false }
  ```
- **result:** `{ "accepted":true, "active_teams":[...] }`.
- **bridge op:** `{ "op":"set_team_priorities", "teams":[...] }` → adjusts
  `TeamPrototype` priorities.

### A.4 `attack` — combat

- **description:** "Order offensive teams to attack-move to a target region.
  Idle attack-role teams move out; the executor handles pathing and engagement.
  You may attack a region you cannot currently see — attacking into the fog is a
  valid strategy (apply pressure, scout-by-force, a timing gamble). When you do,
  the order is carried out and the result carries a warning that you are
  committing blind."
- **inputSchema:**
  ```json
  { "type":"object",
    "properties":{
      "target_region":{ "type":"string", "enum":["<Region>"] },
      "commit":{ "type":"string", "enum":["all","ready_only"],
                 "default":"ready_only" } },
    "required":["target_region"], "additionalProperties":false }
  ```
- **result (visible target):** `{ "accepted":true, "teams_committed":2,
  "target":"enemy_base_north" }`.
- **result (target in fog — still executed):** `{ "accepted":true,
  "teams_committed":2, "target":"center", "warning":"target_region not currently
  visible — committing into fog; enemy strength there is unknown" }`. The order is
  **never rejected for fog** — visibility only shapes the warning, not whether the
  attack happens.
- **rejection is resource-only:** `{ "accepted":false, "reason":"no attack-role
  teams available" }` when there is simply nothing to send.
- **bridge op:** `{ "op":"attack", "region":..., "commit":... }` → sets attack
  target + releases ready teams (raw attack-move `GameMessage`s under the hood).
  The bridge fills `warning` by checking the region's shroud status via
  `PartitionManager` at order time — the same query that fogs the observation, now
  used only to annotate, not to gate.

### A.5 `scout` — intel (buys sight vs fog)

- **description:** "Send a cheap unit to reveal a region you can't currently see.
  Costs one unit and some time; results appear in the next get_game_state under
  `enemy`. Scout before committing to an attack on an unseen area."
- **inputSchema:**
  ```json
  { "type":"object",
    "properties":{ "region":{ "type":"string", "enum":["<Region>"] } },
    "required":["region"], "additionalProperties":false }
  ```
- **result:** `{ "accepted":true, "scout_dispatched":"humvee", "region":"center" }`
  or `{ "accepted":false, "reason":"no scoutable unit available" }`.
- **bridge op:** `{ "op":"scout", "region":... }` → raw move `GameMessage` for a
  cheap/idle unit.

### A.6 `wait` — pass time (a first-class move)

- **description:** "Advance the game a short interval without issuing new orders,
  letting production finish and battles resolve. Use deliberately when the right
  move is to mass forces or tech up rather than act."
- **inputSchema:**
  ```json
  { "type":"object",
    "properties":{ "seconds":{ "type":"number","minimum":1,"maximum":30,
                               "default":5 } },
    "additionalProperties":false }
  ```
- **result:** `{ "accepted":true, "waited_seconds":5, "frame":5730 }`.
- **bridge op:** none — the server simply returns after the interval; the sim was
  running the whole time (real-time slow-mo). This is a no-op tool that exists so
  the agent can *choose* to observe.

### v2 tools (declared later, same pattern)

`defend(region)`, `set_enemy_target(player)`, `fire_superweapon(region)`,
`use_generals_power(power, region)` — each maps to the matching
`AISkirmishPlayer` knob (`buildAIBaseDefense`, `acquireEnemy`,
`computeSuperweaponTarget`) via one bridge op.

## Appendix B — How the MCP server "learns" these APIs

There is no training or discovery step — the server **declares** each tool in
code, and the agent **reads** those declarations at connect time. Three layers:

**1. Declaration (server startup).** The server registers each tool from
Appendix A with the MCP server SDK (`@modelcontextprotocol/sdk`,
`McpServer.registerTool(name, {description, inputSchema}, handler)`). The `name`,
`description`, and `inputSchema` are stored in the server's tool registry. This
is the single source of truth — schemas are authored once, in the server, in
`tools/mcp-general/`.

**2. Discovery (agent connects).** When any MCP client connects, it calls the
MCP `tools/list` method. The server returns the registry — every tool's name,
description, and JSON Schema. The client injects each into the model's context as
a callable tool. **This is the entire mechanism by which the agent "learns" the
API.** The `description` fields are the prompt-engineering surface: they are what
make Claude scout before attacking, or use `wait` to mass — so they live with the
server (tunable without an engine rebuild), not in the C++ bridge.

**3. Invocation (agent acts).** The agent calls a tool → client sends MCP
`tools/call {name, arguments}` → the SDK validates `arguments` against that
tool's `inputSchema` (rejecting malformed calls before they reach the game) →
the tool's handler translates the validated args into the one bridge op named in
Appendix A, sends it over the WebSocket, awaits the bridge's ack/JSON, and
returns it as the tool result.

```
handler(args) →  ws.send({op, ...args})  →  [bridge applies to sim]  →  ack/JSON
             ←────────────────────────────────────────────── returned as tool result
```

So each tool is authored in exactly one place (the server) as {name, description,
schema, handler→bridge-op}. The engine bridge only needs to understand the small,
fixed set of `op` strings — it never sees the JSON Schemas or the natural-language
descriptions. Adding a tool = one `registerTool` call + one `op` case in the
bridge; changing how the agent is *taught* to use a tool = editing a description
string, server-side only.
