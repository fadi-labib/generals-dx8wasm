<!-- SPDX-License-Identifier: GPL-3.0-only -->
# LLM Spectator Seat and Overlay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Interfaces changed since this plan was written (noted 2026-09-28; check `docs/LLM-GENERAL.md`
> §5–§6 before executing):**
> - **Nine MCP tools, not eight:** `list_regions` was added. It is server-side: it sends a plain
>   `observe` over `/control`, so the panel sees it as an ordinary `observe` request/reply, never
>   as a `list_regions` op.
> - **MCP results vs. wire replies.** An MCP tool result is now two text blocks (a plain-text
>   report, then compact JSON) and no `structuredContent`; the MCP server slims the snapshot
>   (alias-only `map.regions`, unfinished `build_plan` + `build_plan_done`, no `army.teams`) and
>   adds `changes` and `alerts`. **None of that is on the wire.** This panel reads `/control`
>   traffic, so it sees the engine's raw reply: full `map.regions`, every `build_plan` entry,
>   `army.teams:[]`, and no `changes`/`alerts` (compute them in the reducer if the panel wants
>   them, e.g. by reusing `tools/mcp-general/changes.mjs`'s rules).
> - **New raw snapshot fields** the panel can use: `match_id` (on every observe reply, `ready:false`
>   too; seeded from wall-clock seconds, so it grows across reloads), `build_plan[]`
>   `{template, built, under_construction, queued}`, `team_queue[]` `{team, priority}`,
>   `self.attackers_this_match` (renamed from `attacked_by`, enemies only).
> - **`wait` polls `observe` every 500 ms** (game-time wait), so the panel sees many observe replies
>   per model turn; the plan's own-baseline rule for `losses_since` (Task 5) is still required.
> - **`attack`'s `teams_committed` counts units**, not teams, and the `commit` argument is gone.
>   Task 3's cue text below now says "units".

**Goal:** When a model plays under `-bridge`, the person watching gets a real spectator seat (free camera, observer HUD, readable game) plus an overlay that shows what the model is doing: its orders and their effect, its alerts, its plan, and a map of the regions and targets it is using.

**Architecture:** Three layers. (1) Engine: under `-bridge` the local seat becomes an **observer** slot (`PLAYERTEMPLATE_OBSERVER`, the seat real multiplayer spectators use) instead of the AI opponent's seat; a panel-only `map_info` op returns map extent and region coordinates; bridge write-ops emit in-world cues (minimap ping + on-screen message). (2) `web-mp/control.js` publishes every request/reply passing through the page and can send its own local requests. (3) A collapsible panel over the game (`web-mp/llm-panel*.js`) with an action log, alerts, the current plan, and a canvas map overlay. The panel never calls `observe` itself: it reads the model's observe replies as they pass, so it cannot disturb the loss deltas the model relies on.

**Tech Stack:** C++ (GeneralsX engine, Emscripten), browser JS (classic scripts, no build step, no dependencies), Node test runner + `node:vm` for panel logic.

**Spec:** this plan. Decisions from the user (2026-09-24): **watch only** (no human orders to the model's army); **panel over the game**, collapsible; **a map overlay** for locations, waypoints and anything map-relevant.

## Global Constraints

- **Depends on** `plans/2026-09-24-llm-general-v2.md` being complete (uses its `ready`, `effect`, `losses_since_last_observe`, `threats_near_me`, `match`, `production`, `my_base`/`enemy_start_N`, `build_now`/`train_now`). Execute after it, on the same branch or one based on it.
- Everything stays behind `-control`/`-bridge`; the observer seat is **`-bridge` only** (`-control` keeps the human player). A launch without the flags must execute nothing new; the static export (`scripts/build-static.mjs`) must stay byte-identical — the panel loads only through `gameHtml({ controlChannel: true })`.
- Engine commits to the engine submodule first, pointer second. Author `Fadi Labib <github@fadilabib.com>`; no AI co-author lines. SPDX header on every new file.
- Browser scripts are **classic scripts, never `type="module"`** (they must run before `GeneralsXZH.js`; see `AGENTS.md`). No new dependencies.
- Wire tests: no `-stress` (`OPEN-ITEMS.md` §HEAP); Release build (`GX_BUILD_DIR=build/wasm-engine-release`); use `tools/mcp-general/test/lib/game-harness.mjs` `bootGame`; run long tests in the foreground.
- Anything only a human can confirm (the observer HUD, the look of the panel) gets an entry in `docs/MANUAL-TESTS.md`; machine tests assert what a machine can see.

---

## File structure

| File | Responsibility | Task |
|---|---|---|
| `engine/.../Common/GameEngine.cpp` | `-bridge` seats: slot 0 observer (local), slot 1 bridge AI, slot 2 opponent AI | 1 |
| `engine/.../GameLogic/ControlBridge.{h,cpp}` | `map_info` op; in-world cues on write-ops | 2, 3 |
| `web-mp/control.js` | traffic events; local requests (panel-only) | 4 |
| `web-mp/llm-panel-state.js` | **new** — pure state reducer: traffic → panel model (testable in `node:vm`) | 5 |
| `web-mp/llm-panel.js` | **new** — DOM panel + canvas map; renders the state | 6, 7 |
| `web/game-html.mjs` | load the panel scripts when `controlChannel` is on | 6 |
| `tools/mcp-general/test/*.test.mjs`, `*.wire.test.mjs` | tests | all |
| `docs/LLM-GENERAL.md`, `docs/PLAY-WITH-AN-LLM.md`, `docs/MANUAL-TESTS.md` | docs | 8 |

`engine/...` = `engine/GeneralsX/GeneralsMD/Code/GameEngine`.

---

### Task 1: `-bridge` seats the human as an observer

Today `startGame(0)` makes slot 0 the local seat, and `-bridge` gives slot 0 to the AI opponent: the watcher sits in an AI's seat with no usable HUD and orders the AI overrides.

**Files:** Modify `engine/Source/Common/GameEngine.cpp` (the `-file` bootstrap slot block); Test: `tools/mcp-general/test/observer-seat.wire.test.mjs` (create).

**Interfaces:** Under `-bridge`: slot 0 = `SLOT_PLAYER` "Observer" with `setPlayerTemplate(PLAYERTEMPLATE_OBSERVER)`, no start position; slot 1 = bridge AI (China, start 0 → keep `setStartPos(1)` as today? — see Step 3); slot 2 = opponent AI (USA). Log line `[BRIDGE] local seat: observer`. Without `-bridge` the slots are exactly as before.

- [ ] **Step 1: Failing test**

```js
// SPDX-License-Identifier: GPL-3.0-only
// Under -bridge the local seat must be an observer, the two AIs must still be the bridge player
// (China) and a distinct fighting opponent, and the bridge must still bind to China.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8150 });
let failure;
try {
  assert.ok(g.console.some((l) => /\[BRIDGE\] local seat: observer/.test(l)), 'no "local seat: observer" line');
  assert.equal(g.bind.side, 'China');
  const o = await g.send({ op: 'observe', args: {} });
  assert.equal(o.self.faction, 'China');
  const ai = o.enemy.players.filter((p) => p.is_ai);
  assert.equal(ai.length, 1, `expected exactly one AI enemy, got ${JSON.stringify(o.enemy.players)}`);
  assert.equal(ai[0].faction, 'America');
  assert.ok(!o.enemy.players.some((p) => /observer/i.test(p.faction)), 'the observer must not appear as an enemy');
  console.log('ok — observer seat; China bridge AI vs USA AI');
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
```

- [ ] **Step 2: Run, expect FAIL** (no observer line).

- [ ] **Step 3: Implement.** In the `-file` bootstrap, inside `if (TheGlobalData->m_wasmBridgeSkirmish)`, replace the single opponent slot with an observer in slot 0 and the opponent in slot 2; keep slot 1 (bridge AI) as is:

```cpp
				if (TheGlobalData->m_wasmBridgeSkirmish)
				{
					// The watcher is a spectator, exactly like a multiplayer observer: free camera,
					// observer HUD, no army. Seat 0 stays the local seat (startGame(0)), so it must be
					// the observer, not an AI -- an AI in the local seat leaves the watcher in a seat
					// whose HUD shows nothing and whose orders the AI overrides.
					GameSlot obsSlot;
					obsSlot.setState(SLOT_PLAYER, UnicodeString(L"Observer"));
					obsSlot.setPlayerTemplate(PLAYERTEMPLATE_OBSERVER);
					obsSlot.setColor(-1);
					obsSlot.setStartPos(-1);
					obsSlot.setTeamNumber(-1);
					TheSkirmishGameInfo->setSlot(0, obsSlot);

					const SlotState oppState = stress ? SLOT_BRUTAL_AI
						: (TheGlobalData->m_wasmAIDifficulty < 0 ? SLOT_MED_AI : aiState);
					GameSlot oppSlot;
					oppSlot.setState(oppState);
					oppSlot.setColor(0);
					oppSlot.setPlayerTemplate(usaTmpl);
					oppSlot.setStartPos(0);
					oppSlot.setTeamNumber(-1);
					TheSkirmishGameInfo->setSlot(2, oppSlot);
					fprintf(stderr, "[BRIDGE] local seat: observer\n");
				}
```

Slot 1 keeps `setStartPos(1)`; the opponent takes start 0, so Alpine Assault's two start positions are used by the two AIs and the observer has none. Verify against `GameLogic.cpp` (~line 905, `slot->getPlayerTemplate() == PLAYERTEMPLATE_OBSERVER` skips start-position assignment) that a -1 start position is legal for an observer; if `setColor(-1)` is rejected, use the colour index multiplayer observers get in `LanGameOptionsMenu`/`GameInfo.cpp` (search `PLAYERTEMPLATE_OBSERVER` there) — mirror it exactly.

- [ ] **Step 4: Rebuild Debug + Release; run the new test, `bridge-player.wire`, `opponent.wire`, `combat-awareness.wire` (the opponent moved to slot 2; binding is by faction, so they must still pass). Step 5: Add `docs/MANUAL-TESTS.md` entry "LG-1 observer seat": open the page under `-bridge`, confirm the observer control bar appears, the camera pans with mouse/edge-scroll/arrows, and the observer can switch the view between the two armies. Step 6: Commit (engine, then pointer + test + manual test).**

---

### Task 2: `map_info` — map extent and region coordinates (panel only)

The overlay needs positions; `observe` sends names only. `map_info` is not an MCP tool (the model does not need coordinates); only the panel asks for it.

**Files:** Modify `ControlBridge.cpp` (`tick()` dispatch; new `mapInfo()`), `ControlBridge.h`; Test: `tools/mcp-general/test/map-info.wire.test.mjs` (create).

**Interfaces:** op `map_info` → `{"ready":true,"extent":{"lo":{"x":..,"y":..},"hi":{"x":..,"y":..}},"regions":[{"name":"...","x":..,"y":..,"r":..,"alias":"my_base"|"enemy_start_N"|null}],"starts":[{"x":..,"y":..,"mine":true|false}]}`. Before the bind: `{"ready":false,...}` as `observe` does.

- [ ] **Step 1: Failing test** — boot `-bridge -slowmofps 30`; `send({op:'map_info'})`; assert `extent.hi.x > extent.lo.x`, `regions.length >= 10`, every region inside the extent, exactly one start with `mine:true`, and `regions.find((r) => r.alias === 'my_base')` has the same x/y as the `mine:true` start.
- [ ] **Step 2: Run, expect FAIL** (op not implemented).
- [ ] **Step 3: Implement** — `mapInfo()` using `TheTerrainLogic->getExtent(&ext)` (`Region3D`), `m_regions`, `m_starts`, `m_myStart` (from v2 Task 8; call `resolveMyStart(player)` first). Floats with `%.0f`. Dispatch: `else if (op == "map_info") result = mapInfo();` (before the `apply` branch; not in the write-op list).
- [ ] **Step 4: Rebuild both; run; PASS. Step 5: Commit.**

---

### Task 3: In-world cues for the model's orders

**Files:** Modify `ControlBridge.cpp` (`apply()`: after each accepted `attack`, `scout`, `build_now`, `train_now`); Test: extend `tools/mcp-general/test/build-now.wire.test.mjs` and `scout`/`attack` wire tests with a cue-line check.

**Interfaces:** On each accepted order: `TheRadar->createEvent(&pos, RADAR_EVENT_BATTLE_PLAN, 6.0f)` at the target (attack/scout region centre), and `TheInGameUI->message(UnicodeString(L"LLM: ..."))` with a short text (`LLM: attack enemy_start_1 (4 units)`, `LLM: scout my_base`, `LLM: build ChinaBarracks`, `LLM: train China CT - Tank 21`). Plus a log line `[BRIDGE] cue: <same text>` so tests can see it. Priority ops (`set_build_list`, `set_team_priorities`) post a message only (no ping): `LLM: build order changed` / `LLM: team priorities changed`.

- [ ] **Step 1: Failing test** — in `build-now.wire`, after an accepted `build_now`, `await g.waitLine(/\[BRIDGE\] cue: LLM: build /, 10000)` must match; in `scout.wire` (ported to `bootGame` if not already) after an accepted scout, `/\[BRIDGE\] cue: LLM: scout /`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** — a helper in ControlBridge.cpp:

```cpp
#include "Common/Radar.h"
#include "GameClient/InGameUI.h"
// Tell the watcher what the model just did: a minimap ping at the target (if any) and a line in
// the game's own message area. Visible to whoever is watching; changes no game state.
static void bridgeCue(const Coord3D* where, const AsciiString& text)
{
  if (where && TheRadar) TheRadar->createEvent(where, RADAR_EVENT_BATTLE_PLAN, 6.0f);
  if (TheInGameUI) {
    UnicodeString u; u.translate(text);
    TheInGameUI->messageNoFormat(u);
  }
  fprintf(stderr, "[BRIDGE] cue: %s\n", text.str());
  fflush(stderr);
}
```

Call it right before each accepted reply is returned, e.g. in `attack`: `AsciiString cue; cue.format("LLM: attack %s (%d units)", requested.str(), committed); bridgeCue(&region->center, cue);` (use the requested alias, not `Player_N_Start`). Confirm `UnicodeString::translate(const AsciiString&)` exists (it is used across the engine for this); if its name differs, use that header's Ascii→Unicode conversion.

- [ ] **Step 4: Rebuild both; run; PASS. Step 5: `MANUAL-TESTS.md` "LG-2 cues": the ping appears on the minimap and the message in the message area when the model attacks. Step 6: Commit.**

---

### Task 4: `control.js` publishes traffic and accepts local requests

**Files:** Modify `web-mp/control.js`; Test: extend `tools/mcp-general/test/control-poll.test.mjs`.

**Interfaces:**
- `gxControl.onTraffic(fn)` → registers `fn({dir:'request'|'reply', id, op?, args?, result?, local:boolean, t:ms})`; returns an unsubscribe function. Called for every request taken from the WS inbox, every reply delivered, and local ones.
- `gxControl.request(op, args) → Promise<result>` — queues `{id:<negative>, op, args}` into the same inbox; when `deliver()` sees a negative id it resolves the promise instead of sending over the WS. Negative ids never collide with the Node side's positive ids.

- [ ] **Step 1: Failing test** (in the existing vm harness of `control-poll.test.mjs`):

```js
const seen = [];
gx.onTraffic((e) => seen.push(e));
inject('{"id":3,"op":"observe","args":{}}');
gx.poll(0, 64);
assert.deepEqual([seen[0].dir, seen[0].id, seen[0].op, seen[0].local], ['request', 3, 'observe', false]);
const p = gx.request('map_info', {});
const n = gx.poll(0, 64);
const req = JSON.parse(Buffer.from(heap.subarray(0, n)).toString());
assert.ok(req.id < 0, 'local requests use negative ids');
// deliver a reply for it the way the engine would (UTF8ToString stub reads from `replyText`)
ctx.replyText = JSON.stringify({ id: req.id, result: { ready: true, regions: [] } });
gx.deliver(0, ctx.replyText.length);
assert.deepEqual(await p, { ready: true, regions: [] });
assert.equal(sent.filter((s) => JSON.parse(s).id === req.id).length, 0, 'a local reply must not go over the WS');
```

(Add a `UTF8ToString` stub to the vm context that returns `ctx.replyText`, and a `heap` large enough — 256 bytes.)

- [ ] **Step 2: Run, expect FAIL. Step 3: Implement** — `_listeners = []`, `_nextLocal = -1`, `_localPending = new Map()`; in `poll` after taking a request emit a `request` event (parse id/op/args with `JSON.parse` in a try; a malformed one emits `{dir:'request', id:null}`); in `deliver`, parse the reply, emit a `reply` event, and if `id < 0` resolve `_localPending.get(id)` and **return without sending**; `request(op,args)` pushes `JSON.stringify({id, op, args})` onto `_inbox` and returns a promise (reject after 10 s). Listener exceptions are caught and logged once.
- [ ] **Step 4: PASS; unit suites green. Step 5: Commit.**

---

### Task 5: Panel state — a pure reducer over the traffic

**Files:** Create `web-mp/llm-panel-state.js`; Test: `tools/mcp-general/test/llm-panel-state.test.mjs` (create).

**Interfaces:** Classic script defining `window.gxPanelState = { initial(), reduce(state, event) }` (also works under `node:vm`). `state` = `{ actions: [{t, tool, args, verdict, effect, reason}] (newest first, max 50), alerts: {under_attack, attackers_this_match, threats:[...], losses_since:{...}, match}, plan: {build_order:[...], team_priorities:[...]}, economy: {cash, power:{...}, income}, targets: [{region, kind:'attack'|'scout', t}] (last 10), frame }`.

Rules:
- A `request` with op `observe` is not an action. `set_build_list`, `set_team_priorities`, `attack`, `scout`, `build_now`, `train_now` are actions; their `reply` fills `verdict` (`accepted`), `effect` or `reason`. Pair request→reply by id.
- An `observe` reply with `ready:true` updates `alerts` (under_attack, attackers_this_match, threats = flattened `enemy.players[*].threats_near_me`, `losses_since`, `match`), `economy`, `frame`.
  - **`losses_since` amendment (final-fixes.md §E, 2026-09-24 review):** do NOT copy the engine's
    `losses_since_last_observe` field into `alerts.losses_since`. The panel sees every `observe`
    reply that crosses the wire, including `wait`'s internal 500 ms polls (spec's `wait` polls
    `observe` in a loop and only returns the final snapshot to its own caller — but the panel's
    reducer, wired to the raw traffic, sees each intermediate reply too). The engine's
    `losses_since_last_observe` baseline (`ControlBridge::m_lastLosses`) is shared and reset by
    ANY observe call, so summing it across the panel's own reduce() calls would under- or
    over-count relative to what actually changed since the panel's OWN last update. Instead the
    reducer keeps `state._lastCumulativeLosses` (its own private baseline, not part of the public
    state shape callers should read) and computes `alerts.losses_since` itself as
    `cumulative − state._lastCumulativeLosses` from each reply's cumulative `losses` field (always
    trustworthy — see the same fix applied to the multi-agent host's per-actor deltas in
    `2026-09-25-llm-multi-agent.md` Task 2's amendment), then updates the stored baseline to the
    new cumulative. `initial()` seeds `_lastCumulativeLosses` to all-zero so the very first observe
    reports its full cumulative losses as the delta (mirrors the engine's own first-observe rule).
- An accepted `set_build_list` reply sets `plan.build_order` from `applied_order`; `set_team_priorities` sets `plan.team_priorities` from `active_teams`.
- An accepted `attack`/`scout` pushes a target (`region` = the requested name).
- Local traffic (`local:true`) never becomes an action.

- [ ] **Step 1: Failing tests** — feed a sequence (observe reply with under_attack true and one threat; set_build_list request+accepted reply; attack request+reply with warning; scout rejected with reason; a local map_info pair) and assert the resulting state field by field, including: the rejected scout is an action with `verdict:false` and its `reason`; the local pair produced no action; targets contain only the accepted attack.
- [ ] **Step 2: FAIL. Step 3: Implement** the reducer (plain functions, no DOM, no timers). **Step 4: PASS. Step 5: Commit.**

---

### Task 6: The panel over the game

**Files:** Create `web-mp/llm-panel.js`; Modify `web/game-html.mjs` (when `controlChannel` is on, add `<script src="${mpPrefix}llm-panel-state.js"></script>` and `<script src="${mpPrefix}llm-panel.js"></script>` after `control.js`); Test: extend `tools/mcp-general/test/control-poll.test.mjs` or a new `game-html-panel.test.mjs` — `gameHtml({})` has neither script; `gameHtml({controlChannel:true})` has both, after `control.js`.

**Interfaces:** `llm-panel.js` subscribes `gxControl.onTraffic` → `gxPanelState.reduce` → renders at most 4×/s. Panel: fixed to the right edge, collapsible to a tab labelled "LLM", remembers collapsed/expanded in `localStorage` (try/catch). Sections, top to bottom:
1. **Status line** — `match`, frame → game time (`frame/30` as mm:ss), cash, power surplus (red when negative).
2. **Alerts** — red "UNDER ATTACK" with attackers when true; threats list; losses since last look (`−2 units, −1 building, +3 kills`).
3. **Last orders** — newest first: tool, one-line args, and the outcome as a chip: `priority_changed` (grey: "priority set — AI acts on its own schedule"), `units_ordered` (blue), `requested_now` (green), rejected (amber, with the reason).
4. **Plan** — current build order and team priorities.
5. **Map** (Task 7).
6. **What the model can do** — the 9 tools with one line each, greyed with a reason when currently pointless (e.g. `attack` greyed "no combat units yet" when the last observe's `army.total` counts only harvesters/dozers; `build_now` never greyed).

Pointer events on the panel must not reach the game canvas (`stopPropagation` on `pointerdown`, as the About panel does in `game-html.mjs`). Keyboard focus never moves to the panel on its own.

- [ ] **Step 1: Failing unit test** for the `gameHtml` inclusion; **Step 2: FAIL; Step 3: implement** `game-html.mjs` + `llm-panel.js` (DOM built with `document.createElement`, styles in one `<style>` it injects, colours with enough contrast on the game's dark scene); **Step 4: PASS; Step 5: wire smoke** — boot `-bridge`, send one `set_build_list` through `g.send`, and assert via CDP `Runtime.evaluate` that `document.querySelector('#gx-llm-panel')` exists and its text contains `priority_changed`. Add the evaluate helper to the harness as `g.evaluate(expr)` if not present (small: `cdp('Runtime.evaluate', {expression, returnByValue:true}, sessionId)`). **Step 6: `MANUAL-TESTS.md` "LG-3 panel". Step 7: Commit.**

---

### Task 7: The map overlay

**Files:** Modify `web-mp/llm-panel.js` (map section); Test: extend the Task 6 wire smoke.

**Interfaces:** On first `ready` observe reply the panel calls `gxControl.request('map_info', {})` once (retry every 5 s until ready). It draws a canvas (the panel's width, map aspect ratio) of the map extent with:
- named starts: `my_base` (filled, the model's colour) and `enemy_start_N` (outlined, opponent colour), labelled;
- **waypoints and regions**: small dots, hidden by default behind a "show all waypoints (N)" toggle; hovering a dot shows its name;
- **targets**: each recent attack (red arrow from `my_base` to the target) and scout (dashed eye marker) from `state.targets`, fading over 60 s;
- a legend.

World→canvas: `cx = (x - lo.x) / (hi.x - lo.x) * W`, `cy = H - (y - lo.y) / (hi.y - lo.y) * H` (world y up, canvas y down).

- [ ] **Step 1: Failing wire assertion** — after one accepted `attack enemy_start_1`, `g.evaluate` returns the panel's map model (expose `window.gxLlmPanel.mapModel()` → `{regions:N, targets:[...], starts:[...]}`) with `targets[0].region === 'enemy_start_1'` and `starts.length >= 2`. **Step 2: FAIL; Step 3: implement; Step 4: PASS; Step 5: `MANUAL-TESTS.md` "LG-4 map": the arrow points at the enemy start on the drawn map; the toggle shows the waypoints; hover names them. Step 6: Commit.**

---

### Task 8: Docs and a watched match

**Files:** `docs/LLM-GENERAL.md` (new §: spectator seat, cues, panel, map; `map_info` in the wire protocol as panel-only; §9 cost table: the panel scripts load only under `controlChannel`), `docs/PLAY-WITH-AN-LLM.md` (step 3: what you see — observer HUD, the panel, the map; "watch only" stated; `-control` for playing yourself), `README.md` runtime-flags row for `-bridge` updated ("you watch as an observer").

- [ ] **Step 1: Docs.** **Step 2: Full verification** — `ci.sh` ALL GREEN; unit suites; every wire test; the static export check (`gameHtml({})` byte-identical to `main`'s; `build-static.mjs` copies no panel file). **Step 3: A watched match** with Claude Code and the Release build: run the four `MANUAL-TESTS.md` LG entries, record results in `RESULTS-llm-general.md`. **Step 4: Commit; push engine then repo.**

---

## Self-review notes

- User decisions covered: watch only (Task 1 observer seat; no human-order path anywhere), panel over the game (Task 6), map overlay with locations/waypoints/targets (Task 7), in-world visuals (Task 3 pings + messages).
- The panel reads the model's observe replies instead of polling, so v2's `losses_since_last_observe` stays the model's own; its only request is `map_info`, which has no side effects.
- Verify before building: an observer slot's colour/start-position values (mirror multiplayer), `UnicodeString::translate`, `RADAR_EVENT_BATTLE_PLAN` rendering for a local observer (if observers do not see radar events for other players, use `createPlayerEvent` with the bridge player — Task 3 notes the fallback in its manual test).
- Not in scope: the observer switching which army's HUD they see is the engine's own observer feature (manual test LG-1 verifies it exists on web); co-op orders (declined: watch only).
