# LLM General (MCP-controlled Zero Hour) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an external strategist — an MCP-connected LLM *or* a human typing in a chatbox — play a full Command & Conquer: Generals Zero Hour skirmish against the built-in AI, by issuing high-level orders through a small, typed tool surface, watched live in the browser.

**Architecture:** Four decoupled layers (strategist → MCP server → in-engine control bridge → game). The bridge reads a fog-limited observation and applies orders by (a) mutating the `Player`'s build list + `TeamPrototype` priorities for production and (b) issuing `MessageStream` orders (the human-input path) for movement/attack/scout. The engine's own `AISkirmishPlayer` remains the fast executor. Transport is a browser↔local-process WebSocket (the existing `gxNet`/`local-broker.mjs` pattern). Telemetry is file-based OpenTelemetry emitted from the MCP server + bridge.

**Tech Stack:** C++ (Emscripten/wasm, `MAIN_THREAD_EM_ASM`), plain ESM JavaScript (`.mjs`, Node ≥ 18 with built-in `WebSocket`), `@modelcontextprotocol/sdk`, `@opentelemetry/sdk-node` + OTLP file/collector, Playwright for headless E2E. Build: `cmake --preset` per repo; game build in `generals-dx8wasm`.

**Spec:** `docs/superpowers/specs/2026-07-21-llm-general-mcp-design.md` (approved). Read §4 (observation), §5/Appendix A (tools), §10–12 (decisions/modes/telemetry).

## Global Constraints

- **SPDX header on every new source file** (first line): `// SPDX-License-Identifier: GPL-3.0-only` (C++/JS) or `# SPDX-License-Identifier: GPL-3.0-only` (shell/python).
- **Commit author:** `Fadi Labib <github@fadilabib.com>`. **NEVER** add an AI co-author line. (`scripts/check.sh` enforces this as a PostToolUse hook.)
- **Coverage, not silence:** any unknown op / tool / token must log loudly + return an explicit `{accepted:false, reason:...}` or `warning`, never drop silently.
- **wasm threading:** game logic runs under `-sPROXY_TO_PTHREAD=1`. All C++→JS calls that touch `window.*` MUST use `MAIN_THREAD_EM_ASM` / `MAIN_THREAD_EM_ASM_INT`, never plain `EM_ASM`.
- **Module system:** ESM only (`.mjs`, `import`). No TypeScript toolchain — write JS with JSDoc types.
- **Tests:** plain `node` + `node:assert/strict` (no test framework); browser/E2E via Playwright, matching `web-runtime/test/*.mjs`.
- **v1 scope:** two *solo* control modes (AI-autonomous, human-via-chat) + file OTel. Co-op, agent-vs-agent, v2 tools (`defend`/`set_enemy_target`/`fire_superweapon`) are out.
- **Repo:** all paths below are in `/home/fla/projects/personal/generals-dx8wasm` unless prefixed `dx8wasm/`.
- **Locality of control:** v1 runs one bridge-controlled player vs the built-in AI, **local single-player** — so CRC/lockstep desync is not a v1 concern (it becomes one only for v2 agent-vs-agent).

## File Structure

**Engine (C++) — `engine/GeneralsX/GeneralsMD/Code/GameEngine/`:**
- `Include/GameLogic/ControlBridge.h` — bridge class declaration + `TheControlBridge` global.
- `Source/GameLogic/ControlBridge.cpp` — observe/apply/regions/JSON + `MAIN_THREAD_EM_ASM` glue.
- `Source/Common/GameEngine.cpp` — **modify**: call `TheControlBridge->tick()` from `wasm_engine_frame` (~line 1230); bootstrap a bridge-controlled slot (~line 856); slow-mo via `TheFramePacer`.

**Browser JS — `web-mp/`:**
- `control.js` — `window.gxControl` singleton (heap read/write, message queue between wasm and WS).
- `chat.js` — human chat UI + mode switch (Phase 6).

**Node tooling — `tools/mcp-general/`:**
- `package.json`, `control-channel.mjs` (WS attach), `mcp-server.mjs` (tools), `tools.mjs` (the 6 tool defs), `nl-translator.mjs` (Phase 6), `telemetry.mjs` (Phase 7), `test/*.mjs`.
- `scripts/serve-game.mjs` — **modify**: `attachControlChannel(server, {path:'/control'})`.

**Docs:** `docs/superpowers/RESULTS-llm-general.md` (per-phase results log).

---

## Phase 0 — De-risk: runtime knob mutation (the §8 spike)

Goal: prove that, mid-match, we can reorder a `Player`'s build list and bump a `TeamPrototype`'s priority and the skirmish AI acts on it, with no crash. If this fails, the whole "steer the knobs" design changes before we build anything else.

### Task 0.1: Spike hook that mutates build list + team priority at a fixed frame

**Files:**
- Create: `engine/GeneralsX/GeneralsMD/Code/GameEngine/Source/GameLogic/ControlSpike.cpp`
- Modify: `engine/GeneralsX/GeneralsMD/Code/GameEngine/Source/Common/GameEngine.cpp` (call the spike from `wasm_engine_frame`, next to the existing `wasm_stress_spawn()` at ~line 1230)

**Interfaces:**
- Produces: `void control_spike_tick(void);` — called once per frame; self-gates to fire once at logic frame 300 (~10s at 30fps).

- [ ] **Step 1: Write the spike source (real API, from spec §7 + engine map)**

```cpp
// SPDX-License-Identifier: GPL-3.0-only
// ControlSpike.cpp — TEMPORARY Phase-0 spike. Deleted in Task 0.4.
#include "PreRTS.h"
#include "Common/Player.h"
#include "Common/PlayerList.h"
#include "Common/Team.h"
#include "GameLogic/GameLogic.h"
#include "GameLogic/SidesList.h"   // BuildListInfo

// Find the first computer-controlled skirmish player (not the local human, slot 0).
static Player *findAIPlayer(void)
{
  for (Int i = 0; i < ThePlayerList->getPlayerCount(); ++i) {
    Player *p = ThePlayerList->getNthPlayer(i);
    if (p && p->isSkirmishAIPlayer())
      return p;
  }
  return NULL;
}

void control_spike_tick(void)
{
  if (TheGameLogic == NULL) return;
  if (TheGameLogic->getFrame() != 300) return;    // fire once

  Player *ai = findAIPlayer();
  if (ai == NULL) { fprintf(stderr, "[SPIKE] no AI player found\n"); return; }

  // (a) Move the LAST build-list entry to the FRONT (a visible reorder).
  BuildListInfo *head = ai->getBuildList();
  if (head && head->getNext()) {
    BuildListInfo *prev = head, *cur = head->getNext();
    while (cur->getNext()) { prev = cur; cur = cur->getNext(); }   // cur = last
    prev->setNextBuildList(NULL);                                  // detach last
    cur->setNextBuildList(head);                                   // last -> old head
    ai->setBuildList(cur);                                         // new head = last
    fprintf(stderr, "[SPIKE] build list reordered; new head=%s\n",
            cur->getTemplateName().str());
  }

  // (b) Bump every team prototype's production priority by +5.
  const Player::PlayerTeamList *teams = ai->getPlayerTeams();
  for (Player::PlayerTeamList::const_iterator t = teams->begin(); t != teams->end(); ++t) {
    TeamTemplateInfo *info = const_cast<TeamTemplateInfo*>((*t)->getTemplateInfo());
    info->m_productionPriority += 5;
  }
  fprintf(stderr, "[SPIKE] bumped %zu team priorities\n", teams->size());
}
```

- [ ] **Step 2: Declare + call it from the frame tick**

In `GameEngine.cpp`, near the top add `extern void control_spike_tick(void);`. Inside `wasm_engine_frame` (the `#ifdef __EMSCRIPTEN__` per-frame callback, ~line 1227), immediately after the existing `wasm_stress_spawn();` call (~line 1230), add:
```cpp
    control_spike_tick();
```

- [ ] **Step 3: Add the spike to the engine CMake sources**

Find where GameLogic AI sources are listed (grep the game CMake for `AISkirmishPlayer.cpp`) and add `Source/GameLogic/ControlSpike.cpp` to the same source list.

Run: `grep -rn "AISkirmishPlayer.cpp" engine/GeneralsX/GeneralsMD/Code/GameEngine/CMakeLists.txt engine/**/CMakeLists.txt 2>/dev/null`
Expected: one match; add the sibling line.

- [ ] **Step 4: Build the wasm engine**

Run: `cd engine/GeneralsX && cmake --build build/wasm-engine 2>&1 | tail -20` (use the repo's actual game build command — check `AGENTS.md` / `scripts/` for the exact preset; the dx8wasm smokes use `bash scripts/build-wasm.sh`, the game has its own `emscripten.cmake`).
Expected: links clean; `control_spike_tick` resolves.

- [ ] **Step 5: Run a headless skirmish and capture the spike log**

Use the existing capture harness (per memory `generals-dx8wasm-capture-harness` / `serve-game.mjs` with `MAP=`/`EXTRA=` auto-skirmish). Boot a skirmish, let it run past frame 300, and grep the console/stderr for `[SPIKE]`.
Run: `node scripts/serve-game.mjs` then drive a headless browser to the page (see the real-GPU headless verify method in memory), OR the existing capture tool.
Expected: stderr shows `[SPIKE] build list reordered; new head=...` and `[SPIKE] bumped N team priorities`, and the game does **not** crash in the following ~20 s.

- [ ] **Step 6: Verify the AI acted on the change (not just that it didn't crash)**

Let the match run ~60 s after the spike. Confirm via screenshot/log that the AI's *next constructed structure* matches the new build-list head (the reordered template), and/or that it starts producing the now-higher-priority teams.
Expected: observable behavior change attributable to the mutation. Record the evidence.

- [ ] **Step 7: Commit the spike (kept only until Task 0.4)**

```bash
git add engine/GeneralsX/GeneralsMD/Code/GameEngine/Source/GameLogic/ControlSpike.cpp \
        engine/GeneralsX/GeneralsMD/Code/GameEngine/Source/Common/GameEngine.cpp \
        engine/GeneralsX/GeneralsMD/Code/GameEngine/CMakeLists.txt
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit --author="Fadi Labib <github@fadilabib.com>" \
  -m "spike: prove runtime build-list + team-priority mutation (LLM-general Phase 0)"
```

### Task 0.2: Decision gate

- [ ] **Step 1: Record the outcome in the results log**

Create `docs/superpowers/RESULTS-llm-general.md` with a "Phase 0" section: did the AI act on the mutation? any crash/instability? Decide: **PROCEED** (knobs are safe → build the real bridge on them) or **FALLBACK** (knobs unsafe → production also goes through `MessageStream`, revise Phase 3). Commit it (same author flags).

> **If FALLBACK:** stop and revise the spec §5 mapping for `set_build_priorities`/`set_team_priorities` to a MessageStream/production-queue path before continuing. The rest of the plan assumes PROCEED.

### Task 0.3 (deferred to end of Phase 3): remove the spike

Tracked here so it isn't forgotten; executed as Task 3.5 once real `apply()` exists.

---

## Phase 1 — Control bridge: `observe()` (read-only)

Goal: an in-engine `ControlBridge` that serializes the spec-§4 fog-limited observation as JSON, plus auto-derived map regions. No transport yet — a temporary `fprintf` dump proves the JSON.

### Task 1.1: Bridge skeleton + region derivation

**Files:**
- Create: `engine/.../Include/GameLogic/ControlBridge.h`
- Create: `engine/.../Source/GameLogic/ControlBridge.cpp`
- Modify: game `CMakeLists.txt` (add `ControlBridge.cpp`)

**Interfaces:**
- Produces:
  - `class ControlBridge { public: void init(); void tick(); AsciiString observe(Int playerIndex); ... };`
  - `extern ControlBridge *TheControlBridge;`
  - `struct Region { AsciiString name; Coord3D center; Real radius; };` (radius 0 for waypoint-point regions)

- [ ] **Step 1: Write the header**

```cpp
// SPDX-License-Identifier: GPL-3.0-only
#pragma once
#include "Common/AsciiString.h"
#include "Lib/BaseType.h"
#include "Common/GameType.h"   // Coord3D
#include <vector>

struct BridgeRegion { AsciiString name; Coord3D center; Real radius; };

class ControlBridge
{
public:
  void init();                       // enumerate regions from the loaded map
  void tick();                       // per-frame; drains the WS command queue (Phase 2)
  AsciiString observe(Int playerIndex);        // spec §4 JSON
  const std::vector<BridgeRegion>& regions() const { return m_regions; }
  const BridgeRegion* regionByName(const AsciiString& n) const;
  Int bridgePlayerIndex() const { return m_bridgePlayerIndex; }
  void setBridgePlayerIndex(Int i) { m_bridgePlayerIndex = i; }
private:
  std::vector<BridgeRegion> m_regions;
  Int  m_bridgePlayerIndex = -1;
  Bool m_regionsBuilt = false;
};
extern ControlBridge *TheControlBridge;
```

- [ ] **Step 2: Implement region derivation (waypoints + polygon areas)**

```cpp
// SPDX-License-Identifier: GPL-3.0-only
#include "PreRTS.h"
#include "GameLogic/ControlBridge.h"
#include "GameLogic/TerrainLogic.h"     // TheTerrainLogic, Waypoint
#include "GameLogic/PolygonTrigger.h"

ControlBridge *TheControlBridge = NULL;

void ControlBridge::init()
{
  m_regions.clear();
  for (Waypoint *w = TheTerrainLogic ? TheTerrainLogic->getFirstWaypoint() : NULL;
       w; w = w->getNext()) {
    BridgeRegion r; r.name = w->getName(); r.center = *w->getLocation(); r.radius = 0.0f;
    m_regions.push_back(r);
  }
  for (PolygonTrigger *t = PolygonTrigger::getFirstPolygonTrigger(); t; t = t->getNext()) {
    BridgeRegion r; r.name = t->getTriggerName();
    t->getCenterPoint(&r.center); r.radius = t->getRadius();
    m_regions.push_back(r);
  }
  m_regionsBuilt = true;
  fprintf(stderr, "[BRIDGE] %zu regions derived\n", m_regions.size());
}

const BridgeRegion* ControlBridge::regionByName(const AsciiString& n) const
{
  for (const BridgeRegion& r : m_regions) if (r.name == n) return &r;
  return NULL;
}
```

- [ ] **Step 3: Instantiate + init the bridge at match start**

In `GameEngine.cpp`, in the skirmish bootstrap block (~line 893, after `startGame`), add: `if (!TheControlBridge) TheControlBridge = new ControlBridge(); TheControlBridge->init();` and `#include "GameLogic/ControlBridge.h"`.

- [ ] **Step 4: Build; run headless; assert regions logged**

Run the Phase-0 build + boot; grep for `[BRIDGE] N regions derived` with N > 0.
Expected: N matches the map's waypoint + area count.

- [ ] **Step 5: Commit** (author flags as above): `feat(engine): control bridge skeleton + map region derivation`

### Task 1.2: `observe()` — serialize the fog-limited state

**Files:** Modify `ControlBridge.cpp` (+ a tiny JSON string builder helper).

**Interfaces:**
- Consumes: `Player` API (`getMoney()->countMoney()`, `getEnergy()->getProduction()/getConsumption()`, `getSide()`, `iterateObjects()`, `countBuildings()`, `getPlayerTeams()`), `ThePartitionManager->getShroudStatusForPlayer(idx, &coord)`, `obj->getShroudedStatus(idx)`.
- Produces: `AsciiString ControlBridge::observe(Int playerIndex)` returning one JSON object (spec §4 shape).

- [ ] **Step 1: Write a failing headless assertion first (TDD)**

Add a temporary debug op: have `tick()` (guarded to fire once at frame 200) call `observe(m_bridgePlayerIndex)` and `fprintf(stderr, "[OBS] %s\n", json.str())`. The "test" is a `.mjs` that boots the match and asserts the emitted line parses as JSON and contains `self.cash`, `self.power`, `structures`, `army`, `map.regions`, and an `enemy` object whose contents respect fog.

Create `web-runtime/test/observe.headless.test.mjs` mirroring `phase2.gpu.test.mjs` structure (node:http static server over the game build + Playwright + `waitForFunction`), capturing console lines that start with `[OBS]`.
Run: `node web-runtime/test/observe.headless.test.mjs`
Expected: FAIL — no `[OBS]` line yet / JSON missing keys.

- [ ] **Step 2: Implement `observe()`**

Build the JSON with a small hand-rolled string builder (avoid pulling a JSON lib into the engine). Self section from `Player`; economy/structures/army by iterating owned objects via `iterateObjects` (classify by `KindOf` mask / `ThingTemplate` name); production from the objects' `ProductionUpdate` if reachable, else omit for v1. **Enemy section is fog-gated:** for each enemy object, include it only if `obj->getShroudedStatus(playerIndex)` is `OBJECTSHROUD_CLEAR` or `OBJECTSHROUD_PARTIAL_CLEAR` — otherwise skip (that is the fog enforcement). Map section lists `regions()` names.

Show the exact skeleton (fill unit/structure classification inline — no placeholder):
```cpp
AsciiString ControlBridge::observe(Int idx)
{
  Player *me = ThePlayerList->getNthPlayer(idx);
  AsciiString j; j.format("{\"frame\":%d,\"self\":{", TheGameLogic->getFrame());
  j.concat(...);   // cash, power {produced,consumed,surplus}, faction=me->getSide()
  // structures{}: iterate me's objects, tally by template/kind
  // army{ total, by_type, teams[] }: same
  // enemy{}: for each enemy player's objects, gate on getShroudedStatus(idx)
  // map{ regions:[names] }
  j.concat("}");
  return j;
}
```
(The implementer writes the full classification; every field in spec §4 must appear. Use `me->iterateObjects(cb, &ctx)` with a struct accumulator.)

- [ ] **Step 3: Run the test; iterate to green**

Run: `node web-runtime/test/observe.headless.test.mjs`
Expected: PASS — JSON parses, all required keys present, an unscouted enemy structure is absent, and appears only after it's been seen. (For the fog sub-assertion, scout is not built yet — assert the *presence-gating logic* by checking the enemy section only lists currently-visible objects at the sampled frame.)

- [ ] **Step 4: Commit:** `feat(engine): control bridge observe() — fog-limited state JSON`

---

## Phase 2 — WS transport (browser ↔ local process)

Goal: a `window.gxControl` browser singleton + a Node control channel attached to `serve-game.mjs`, carrying a JSON `{op, ...}` envelope. The bridge's `tick()` drains inbound ops and pushes replies. This replaces the temporary `fprintf` with a real request/response channel.

### Task 2.1: Define the wire envelope + the browser `gxControl` singleton

**Files:** Create `web-mp/control.js`; modify `scripts/serve-game.mjs` (load `control.js` before the engine `.js`, same place `netbridge.js` loads).

**Interfaces (the envelope — settles spec §13 open item):**
- Request (Node→browser→wasm): `{"id":<int>,"op":"observe"|"set_build_list"|"set_team_priorities"|"attack"|"scout","args":{...}}`
- Reply (wasm→browser→Node): `{"id":<int>,"result":{...}}` (the `result` is the tool result JSON from the bridge).

- [ ] **Step 1: Write `control.js`** — mirrors `gxNet` (a `window.gxControl` with a FIFO inbound queue the wasm side polls, and a `deliver(jsonStr)` the wasm side calls to send replies; the WS wiring is filled by Task 2.2).

```js
// SPDX-License-Identifier: GPL-3.0-only
'use strict';
(function () {
  class GxControl {
    constructor() { this._inbox = []; this._ws = null; }
    attachWS(ws) {
      this._ws = ws;
      ws.addEventListener('message', (e) => {
        try { this._inbox.push(String(e.data)); } catch (_) {}
      });
    }
    // Called from wasm (MAIN_THREAD_EM_ASM_INT): copy next request into heap buf.
    // Returns byte length written, 0 if none.
    poll(bufPtr, bufLen) {
      if (!this._inbox.length) return 0;
      const s = this._inbox.shift();
      const bytes = new TextEncoder().encode(s);
      if (bytes.length > bufLen) return 0;               // caller retries w/ bigger buf
      HEAPU8.set(bytes, bufPtr);
      return bytes.length;
    }
    // Called from wasm: send a reply string back over the WS.
    deliver(strPtr, strLen) {
      const s = UTF8ToString(strPtr, strLen);
      if (this._ws && this._ws.readyState === 1) this._ws.send(s);
    }
  }
  window.gxControl = new GxControl();
})();
```

- [ ] **Step 2: Open the WS from the browser to the control channel**

In `control.js`, on load, connect to `location.origin.replace(/^http/,'ws') + '/control'` (mirror `signaling.js`), and call `window.gxControl.attachWS(ws)`.

- [ ] **Step 3: Load `control.js` before the engine in `serve-game.mjs`** (next to the `netbridge.js`/`signaling.js` script tags). Preserve COOP/COEP.

- [ ] **Step 4: Commit:** `feat(web): gxControl browser singleton + control WS envelope`

### Task 2.2: Node control channel attached to the HTTP server

**Files:** Create `tools/mcp-general/control-channel.mjs`; modify `scripts/serve-game.mjs` (call `attachControlChannel`).

**Interfaces:**
- Produces: `export function attachControlChannel(server, {path='/control'}={}) → { send(obj):Promise<reply> }` — copy the `wsAccept`/`wsFrame`/`wsParse` helpers from `web-mp/local-broker.mjs` (zero-dep RFC6455), match request/reply by `id`.

- [ ] **Step 1: Write a failing unit test (mock browser client)**

`tools/mcp-general/test/control-channel.test.mjs`: start an http server, `attachControlChannel(server)`, connect a Node `WebSocket` client that echoes a canned reply for `op:"observe"`, call `.send({op:'observe'})`, assert the promise resolves with the echoed `result`.
Run: `node tools/mcp-general/test/control-channel.test.mjs`
Expected: FAIL — module not found.

- [ ] **Step 2: Implement `control-channel.mjs`** (copy `wsAccept`/`wsFrame`/`wsParse` from `local-broker.mjs`; maintain a `Map<id, resolve>`; `send()` assigns an incrementing `id`, frames the JSON, and returns a promise resolved when a reply with that `id` arrives; 10 s timeout → reject).

- [ ] **Step 3: Run test to green.** Expected: PASS.

- [ ] **Step 4: Attach it in `serve-game.mjs`** alongside `attachLocalBroker`: `const control = attachControlChannel(server, { path: '/control' });` and export/hold `control` for the MCP server (Phase 5).

- [ ] **Step 5: Commit:** `feat(tools): Node control channel WS attached to serve-game`

### Task 2.3: Wire the bridge `tick()` to the WS (wasm side)

**Files:** Modify `ControlBridge.cpp` (`tick()` polls `gxControl.poll`, dispatches to `observe`/apply, calls `gxControl.deliver`).

- [ ] **Step 1: Implement `tick()` dispatch**

```cpp
void ControlBridge::tick()
{
  if (m_bridgePlayerIndex < 0) return;
  char buf[8192];
  Int n = MAIN_THREAD_EM_ASM_INT(
    { return (typeof gxControl!=='undefined') ? gxControl.poll($0,$1) : 0; },
    (Int)buf, (Int)sizeof(buf));
  if (n <= 0) return;
  buf[n] = 0;
  // parse {id, op, args} with a minimal JSON reader (fields are simple),
  // dispatch: op=="observe" -> observe(); else apply(op, args) [Phase 3]
  AsciiString reply; reply.format("{\"id\":%d,\"result\":%s}", parsedId, resultJson.str());
  MAIN_THREAD_EM_ASM({ if (typeof gxControl!=='undefined') gxControl.deliver($0,$1); },
                     (Int)reply.str(), (Int)reply.getLength());
}
```
Call `TheControlBridge->tick()` from `wasm_engine_frame` (replace the Phase-0 spike call site). Use a tiny in-file JSON reader for the flat `{id,op,args}` (no lib in-engine).

- [ ] **Step 2: E2E test — observe over the wire**

Extend `control-channel.test.mjs` (or a new `observe.wire.test.mjs`) to boot the real game headless, `attachControlChannel`, `.send({op:'observe'})`, and assert a valid spec-§4 JSON `result`.
Run: `node tools/mcp-general/test/observe.wire.test.mjs`
Expected: PASS.

- [ ] **Step 3: Commit:** `feat(engine): bridge tick drains control WS, answers observe`

---

## Phase 3 — `apply()` ops (the write path)

Goal: implement the four v1 write ops. Production ops mutate `Player` knobs (validated by Phase 0); movement ops use `TheMessageStream` (human-input mirror). Each op returns the exact result shape from spec Appendix A.

### Task 3.1: `set_build_priorities`

**Files:** Modify `ControlBridge.cpp` (add `apply()` + this op).

**Interfaces:**
- Consumes: `Player::getBuildList()/setBuildList()`, `BuildListInfo::getNext/setNextBuildList/getTemplateName`.
- Produces: result `{"accepted":true,"applied_order":[...]}`.

- [ ] **Step 1: Failing wire test** — `.send({op:'set_build_list', args:{order:['power_plant','war_factory']}})`, then a later `observe`, assert the AI's next structure matches the new head within N frames. FAIL first.
- [ ] **Step 2: Implement** — rebuild the `BuildListInfo` linked list to match `order` (reusing existing nodes where the template matches; drop nodes for templates this faction can't build and reflect that in `applied_order`), `setBuildList(newHead)`.
- [ ] **Step 3: Green.** - [ ] **Step 4: Commit:** `feat(engine): apply set_build_priorities`

### Task 3.2: `set_team_priorities`

- [ ] **Step 1: Failing wire test** (`op:'set_team_priorities'` with `{teams:[{unit,priority}]}`; assert priorities reflected).
- [ ] **Step 2: Implement** — for each requested unit, find the matching `TeamPrototype` via `me->getPlayerTeams()`, set `const_cast<TeamTemplateInfo*>(proto->getTemplateInfo())->m_productionPriority = priority`. Return `{accepted:true, active_teams:[...]}`.
- [ ] **Step 3: Green.** - [ ] **Step 4: Commit:** `feat(engine): apply set_team_priorities`

### Task 3.3: `attack` (MessageStream human-mirror, with fog warning)

**Files:** Modify `ControlBridge.cpp`.

**Interfaces:**
- Consumes: `TheMessageStream->appendMessage(...)`, `MSG_DO_ATTACKMOVETO`, `appendLocationArgument`, `friend_setPlayerIndex`; selection-group messages (see step 2); `ThePartitionManager->getShroudStatusForPlayer(idx,&center)` for the warning.
- Produces: `{accepted:true, teams_committed:N, target, warning?}` or `{accepted:false, reason:"no attack-role teams available"}`.

- [ ] **Step 1: Failing wire test** — `op:'attack'` at a fogged region returns `accepted:true` **with** `warning`; at a resource-empty state returns `accepted:false`. FAIL first.
- [ ] **Step 2: Implement** — collect the bridge player's combat units (iterate objects, filter by `KindOf` weapon/vehicle & not-dozer), build a selected group for them (`MSG_CREATE_SELECTED_GROUP` family — mirror `CommandXlat.cpp`), then `appendMessage(MSG_DO_ATTACKMOVETO)` + `appendLocationArgument(region.center)`, with `friend_setPlayerIndex(idx)`. **Never reject for fog** — check `getShroudStatusForPlayer(idx,&center)`; if `!= CELLSHROUD_CLEAR`, add the `warning` string. Reject only when no combat units exist.
- [ ] **Step 3: Green.** - [ ] **Step 4: Commit:** `feat(engine): apply attack (msg-stream, fog warns not blocks)`

### Task 3.4: `scout`

- [ ] **Step 1: Failing wire test** — `op:'scout'` dispatches a cheap unit; a later `observe` reveals the region's enemy. FAIL first.
- [ ] **Step 2: Implement** — pick one cheap/idle unit (recon/vehicle), select it, `MSG_DO_MOVETO` to `region.center`. Return `{accepted:true, scout_dispatched, region}` or `{accepted:false, reason:"no scoutable unit available"}`.
- [ ] **Step 3: Green.** - [ ] **Step 4: Commit:** `feat(engine): apply scout`

### Task 3.5: Remove the Phase-0 spike

- [ ] **Step 1: Delete** `ControlSpike.cpp`, its CMake line, and the `control_spike_tick()` call/extern in `GameEngine.cpp`.
- [ ] **Step 2: Build; run the full `tools/mcp-general/test/*.mjs` suite; all green.**
- [ ] **Step 3: Commit:** `chore(engine): remove Phase-0 spike; real apply() supersedes it`

---

## Phase 4 — Slow-mo + match bootstrap

Goal: run the sim slow enough for a strategist loop, and boot a match where **the bridge controls one player** vs the built-in AI.

### Task 4.1: Slow-mo via FramePacer

**Files:** Modify `GameEngine.cpp`.

- [ ] **Step 1:** In the skirmish bootstrap, after `startGame`, add `if (TheFramePacer) { TheFramePacer->setLogicTimeScaleFps(8); TheFramePacer->enableLogicTimeScale(true); }` (8 fps logic ≈ 0.25×). Gate behind an env/arg (e.g. `EXTRA=slowmo`) so normal play is unaffected. `#include "Common/FramePacer.h"`.
- [ ] **Step 2:** Build; boot with slow-mo; confirm by eye/log the sim runs ~4× slower while rendering stays smooth.
- [ ] **Step 3: Commit:** `feat(engine): optional logic slow-mo for strategist control`

### Task 4.2: Bridge-controlled player slot

**Files:** Modify `GameEngine.cpp` bootstrap (~line 856–901).

- [ ] **Step 1:** Designate the human slot (index 0) as the bridge player: `TheControlBridge->setBridgePlayerIndex(0)` after `init()`. (The bridge issues that player's orders via MessageStream `friend_setPlayerIndex(0)`; the built-in `AISkirmishPlayer` remains the opponent thanks to `m_forceSkirmishAI`.)
- [ ] **Step 2:** Add a startup arg `EXTRA=bridge` that enables the control channel + slow-mo + bridge-player wiring together, so a plain launch is unchanged.
- [ ] **Step 3:** Headless test: boot with `EXTRA=bridge`, send `observe`+`set_build_priorities`+`attack`, assert the *bridge player's* economy/army changes over ~90 s (not the AI's).
- [ ] **Step 4: Commit:** `feat(engine): bootstrap bridge-controlled player vs built-in AI`

---

## Phase 5 — MCP server (the 6 tools)

Goal: a Node MCP server exposing the six v1 tools; each `tools/call` validates args and forwards one op to the control channel. This is the piece any MCP client connects to.

### Task 5.1: Package + dependency

**Files:** Create `tools/mcp-general/package.json`.

- [ ] **Step 1:** Write `package.json` (`"type":"module"`, `"license":"GPL-3.0-only"`, deps `@modelcontextprotocol/sdk`), `npm i` in that dir.
Run: `cd tools/mcp-general && npm install`
Expected: `node_modules/@modelcontextprotocol` present.
- [ ] **Step 2: Commit:** `chore(tools): mcp-general package + MCP SDK dep`

### Task 5.2: Tool definitions (schemas from Appendix A)

**Files:** Create `tools/mcp-general/tools.mjs`.

**Interfaces:**
- Produces: `export const TOOLS = [{name, description, inputSchema, op}...]` — the six tools, `inputSchema` copied verbatim from spec Appendix A (with the `Region` enum filled at connect time from a `get_game_state` `map.regions`), and `op` = the control-channel op string.

- [ ] **Step 1: Failing test** — `tools/mcp-general/test/tools.test.mjs` asserts `TOOLS` has exactly the six names, each with `additionalProperties:false` and a non-empty `description`. FAIL first.
- [ ] **Step 2: Implement `tools.mjs`** — full JSON Schemas for `get_game_state`, `set_build_priorities`, `set_team_priorities`, `attack`, `scout`, `wait` (verbatim from Appendix A).
- [ ] **Step 3: Green.** - [ ] **Step 4: Commit:** `feat(tools): v1 MCP tool definitions`

### Task 5.3: MCP server wiring (`registerTool` → control op)

**Files:** Create `tools/mcp-general/mcp-server.mjs`.

**Interfaces:**
- Consumes: `TOOLS` (5.2), `attachControlChannel(...).send(obj)` (2.2).
- Produces: an `McpServer` (stdio transport) whose each tool handler does `const result = await control.send({op, args}); return { content:[{type:'text', text: JSON.stringify(result)}] };`. `wait` handler sleeps `seconds` then returns `{accepted:true, waited_seconds, frame}` (frame from a follow-up observe).

- [ ] **Step 1: Failing test** — `mcp-server.test.mjs` with a **mock control channel**: register tools, invoke each via the SDK's in-memory transport, assert the exact `{op, args}` the mock received (spec §9: "unit test each tool against a mock WS"). FAIL first.
- [ ] **Step 2: Implement** using `McpServer` + `server.registerTool(name, {description, inputSchema}, handler)` for each of `TOOLS`.
- [ ] **Step 3: Green** — all six tools forward the correct op. - [ ] **Step 4: Commit:** `feat(tools): MCP server forwards tools to control channel`

### Task 5.4: `tools/list` conformance

- [ ] **Step 1:** Test that a connected MCP client's `tools/list` returns all six with schemas (proves the discovery mechanism, spec Appendix B). - [ ] **Step 2: Green.** - [ ] **Step 3: Commit:** `test(tools): tools/list discovery conformance`

---

## Phase 6 — Control modes (AI-autonomous + human-via-chat)

### Task 6.1: AI-autonomous — client config + system prompt

**Files:** Create `tools/mcp-general/AGENT.md` (MCP client config snippet + system prompt); `tools/mcp-general/prompts/general-system.md`.

- [ ] **Step 1:** Write the system prompt (RTS general: economy-first, scout before committing, mass before attacking, use `wait` deliberately, fog `warning` = calculated risk).
- [ ] **Step 2:** Write the MCP-client config (Claude Code / Desktop `mcpServers` entry pointing at `mcp-server.mjs` over stdio) + run instructions.
- [ ] **Step 3: Manual acceptance:** launch game with `EXTRA=bridge`, point an MCP client at the server, watch it play a full slow-mo skirmish. Record in RESULTS.
- [ ] **Step 4: Commit:** `docs(tools): AI-autonomous mode — client config + general system prompt`

### Task 6.2: Human-via-chat — NL translator

**Files:** Create `tools/mcp-general/nl-translator.mjs`, `web-mp/chat.js`; modify `serve-game.mjs` (load chat.js) + `control-channel` (accept chat lines).

**Interfaces:**
- Produces: `export async function translate(text, regions): Promise<Array<{name, args}>>` — one Anthropic API call (Opus 4.8) that maps a natural-language command to a sequence of tool calls against `TOOLS`. **Load the `claude-api` skill before writing the Anthropic SDK call** (model id `claude-opus-4-8`, `output_config.format` structured output for the tool-call list — no prefill).

- [ ] **Step 1: Failing test** — `nl-translator.test.mjs`: given "mass tanks then push center", assert it returns a `set_team_priorities` (crusader_tank) then an `attack` (center). Mock the Anthropic client. FAIL first.
- [ ] **Step 2: Implement** the translator with a structured-output schema = an array of `{name, args}` constrained to `TOOLS`. Route each result through the same MCP tool handlers / control channel.
- [ ] **Step 3:** Implement `web-mp/chat.js` — a text input overlay that POSTs the line to a `/chat` endpoint (add to control-channel) → `translate` → tool calls. Add a mode switch (AI-autonomous / human-chat) that gates who emits calls.
- [ ] **Step 4: Green + manual:** type commands, watch them execute. - [ ] **Step 5: Commit:** `feat: human-via-chat control mode (NL translator + chat UI)`

---

## Phase 7 — Telemetry (file-based OpenTelemetry)

**Files:** Create `tools/mcp-general/telemetry.mjs`; modify `mcp-server.mjs` (spans), `control-channel.mjs`/bridge (metrics), add `tools/mcp-general/otel-collector.yaml` (file exporter).

**Interfaces:**
- Produces: `export function initTelemetry() → { tracer, meter }` using `@opentelemetry/sdk-node` with an OTLP exporter → local collector configured with a **file exporter** (spec §12). Add deps to `package.json`.

- [ ] **Step 1: Failing test** — `telemetry.test.mjs`: run a tool call with telemetry on, assert a span was recorded with attributes `tool.name`, `tool.result`, and (co-op-ready) `actor`. Use an in-memory span exporter for the assertion. FAIL first.
- [ ] **Step 2: Implement traces** — wrap each MCP tool handler in a span (root span per match, child per `tools/call`), attributes per spec §12; include fog `warning`.
- [ ] **Step 3: Implement metrics** — the bridge samples per-player gauges each game-second (`cash`, `power_surplus`, `army_value`, `unit_count`, `structure_count`, counters for attacks/scouts/losses), emitted over the control channel and recorded by the meter, tagged `player` + `region`.
- [ ] **Step 4: Match-summary root-span attributes** — winner, duration, army-value delta, strategy label; write the collector config to export traces+metrics to files.
- [ ] **Step 5: Green + a real match writes a readable trace file.** - [ ] **Step 6: Commit:** `feat(tools): file-based OpenTelemetry for matches`

---

## Phase 8 — End-to-end acceptance (scripted agent)

Goal: prove the whole pipe deterministically without an LLM (spec §9).

### Task 8.1: Scripted-agent E2E

**Files:** Create `tools/mcp-general/test/e2e.match.test.mjs`.

- [ ] **Step 1:** Boot the game headless with `EXTRA=bridge`; connect an MCP client (or call handlers directly); run a **fixed tool sequence** (build economy → mass army → scout → attack) on a loop until a win/army-advantage threshold vs the built-in AI, or a frame cap.
- [ ] **Step 2:** Assert the bridge player reaches the threshold (or, minimally, that every tool call round-trips and the bridge player's army value grows over the match). Assert an OTel trace file was produced.
Run: `node tools/mcp-general/test/e2e.match.test.mjs`
Expected: PASS.
- [ ] **Step 3:** Wire this + the other `tools/mcp-general/test/*.mjs` into `scripts/ci.sh` (append after the existing suites).
- [ ] **Step 4: Commit:** `test: scripted-agent E2E match + CI wiring`

### Task 8.2: v1 sign-off

- [ ] **Step 1:** Update `docs/superpowers/RESULTS-llm-general.md` with the v1 acceptance evidence (screenshot of an LLM playing, a trace-file excerpt, E2E green). - [ ] **Step 2: Commit:** `docs: LLM-general v1 acceptance results`

---

## Self-Review

**Spec coverage:** §1 vision → all phases; §2 constraint (strategist + slow tick) → Phase 4; §3 four layers → bridge (P1–3), transport (P2), MCP server (P5), modes (P6); §4 observation → Task 1.2; §5/App-A six tools → Phase 3 (bridge) + Phase 5 (MCP); §6 agent loop → Task 6.1; §7 reuse inventory → P2 (gxControl/local-broker), P4 (forceSkirmishAI/FramePacer); §8 spike → Phase 0; §9 testing → tests in every phase + Phase 8; §10 decisions (regions auto/free-run/both clients/OTel) → Task 1.1, 4.1, 6.1, Phase 7; §11 control modes (both solo, co-op deferred) → Phase 6; §12 telemetry → Phase 7; §13 open items (envelope, server location) → resolved in Task 2.1 (envelope) and Phase 5 (server in `tools/mcp-general`). **No uncovered requirement.**

**Deliberate deviations (flagged):** (1) MCP server in `.mjs`+JSDoc, not TS — repo has no TS toolchain (spec said "Node/TS"; §13 left latitude). (2) Production knobs go through `Player`, not the protected `AISkirmishPlayer::m_ai` — a simplification the exploration surfaced; movement/attack use `TheMessageStream`. (3) v1 is local single-player, so CRC/desync is out of scope until v2 agent-vs-agent.

**Placeholder scan:** engine `observe()`/`apply()` bodies show real API skeletons with every required field named; the implementer fills classification inline (explicitly not "TODO"). No `TBD`/`handle edge cases`/`similar to Task N`.

**Type consistency:** `ControlBridge`, `TheControlBridge`, `BridgeRegion`, `bridgePlayerIndex`, `observe(Int)`, `attachControlChannel`, `control.send`, `TOOLS`, `translate` used consistently across tasks. The wire envelope `{id,op,args}`/`{id,result}` is fixed in Task 2.1 and referenced unchanged in 2.2/2.3/3.x/5.3.
