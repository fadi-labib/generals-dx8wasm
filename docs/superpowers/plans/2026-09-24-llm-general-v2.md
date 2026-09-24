<!-- SPDX-License-Identifier: GPL-3.0-only -->
# LLM General v2 — situational awareness and honest outcomes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the model able to *see* what is happening to its army (attacks, losses, production, match result) and *know* what its orders actually did, fix the orphaned-server port failure, and make the pace configurable — the things that lost the first live match.

**Architecture:** Almost all of it is engine-side reads of state the game already tracks (`Player::getAttackedFrame`, `ScoreKeeper`, `VictoryConditions`, `ProductionUpdateInterface`, `Player_N_Start` waypoints) added to `ControlBridge::observe()`, plus two new write ops (`build_now`, `train_now`) through `Player`'s public script-engine forwarders. Node-side: the MCP server exits with its client, `wait` counts game time, every reply says what kind of effect it had. No new dependencies.

**Tech Stack:** C++ (GeneralsX engine, Emscripten), Node 22 ESM (`tools/mcp-general`), headless Chrome wire tests.

**Spec:** this plan is its own spec. Inputs: the first live match report (`docs/superpowers/RESULTS-llm-general.md`, section "Live match 2026-09-24"), `docs/OPEN-ITEMS.md` §LG, and the limitations list in `docs/LLM-GENERAL.md` §13.

## Global Constraints

- Everything stays behind `-control`/`-bridge`. A launch without them must still execute nothing beyond the flag tests listed in `docs/LLM-GENERAL.md` §9. No task may add work to the non-flag path.
- Engine commits go to `engine/GeneralsX` branch `wasm-build`, pushed to `fork` **before** the parent pointer is pushed.
- Commit author `Fadi Labib <github@fadilabib.com>`; no AI co-author lines (`CLAUDE.md`).
- SPDX header on every new source file.
- Wire tests must **not** use `-stress`: a `-stress` match aborts at logic frame ~315 (`OPEN-ITEMS.md` §HEAP). Use `-aidifficulty hard` for a fighting opponent.
- Wire tests run against the Release build: `GX_BUILD_DIR=build/wasm-engine-release` (Debug renders at 24–35 FPS; combat tests would take too long).
- Oracles follow `docs/HARNESS-TRAPS.md`: an assertion must be impossible to satisfy in the wrong state. Read values back from the engine; never assert on an echo of the request.
- Build: `bash scripts/build-engine.sh z_generals` (Debug) and `BUILD_TYPE=Release bash scripts/build-engine.sh z_generals`. Unit tests: `(cd tools/mcp-general && node --test $(ls test/*.test.mjs | grep -v -e wire -e e2e))`. Gate: `bash scripts/ci.sh` must stay ALL GREEN.
- Logic runs at `LOGICFRAMES_PER_SECOND` = 30 (`Core/GameEngine/Include/Common/GameCommon.h:68`).

## Out of scope (separate plans)

- **Multi-agent / orchestrator.** Waiting on a decision: several agents commanding one army (orchestrator + economy/army/scout specialists; mostly MCP-side) versus agents commanding different armies (engine: per-player binding, per-player fog). Lesson carried forward from the live match: a writer needs **exclusive** ownership of the tools it uses; two agents rewriting the build list in parallel undo each other.
- Engine upstream sync (`OPEN-ITEMS.md` §UP). Single-tab channel, reconnect, `/control` auth (§LG).

## File structure

| File | Responsibility | Tasks |
|---|---|---|
| `tools/mcp-general/mcp-server.mjs` | exit with the client; `wait` in game time; new tools routed | 1, 10 |
| `tools/mcp-general/tools.mjs` | tool definitions: `build_now`, `train_now`; descriptions say what `accepted` means | 9 |
| `tools/mcp-general/test/lib/game-harness.mjs` | **new** — boot the game headless, wait for bind, send with retry (shared by all new wire tests) | 3 |
| `tools/mcp-general/test/*.test.mjs` | unit tests | 1, 9, 10 |
| `tools/mcp-general/test/*.wire.test.mjs` | new wire tests | 3–9 |
| `engine/.../Common/CommandLine.cpp`, `GlobalData.{h,cpp}` | `-slowmofps N` | 2 |
| `engine/.../Common/GameEngine.cpp` | use the configured slow-mo rate | 2 |
| `engine/.../GameLogic/ControlBridge.{h,cpp}` | ready flag, combat state, losses, threats, match, production, semantic regions, `build_now`/`train_now`, `effect` | 3–9 |
| `tools/mcp-general/prompts/general-system.md`, `docs/LLM-GENERAL.md`, `docs/PLAY-WITH-AN-LLM.md`, `docs/OPEN-ITEMS.md` | teach the model the new signals; docs | 11 |

`engine/...` = `engine/GeneralsX/GeneralsMD/Code/GameEngine`.

---

### Task 1: The MCP server exits when its client goes away

The live-match "stale port" failure: the MCP server never exits when Claude Code closes or forks the session, because nothing watches stdin and the HTTP server keeps Node alive. The orphan keeps port 8100, and the next session's server dies with `EADDRINUSE`. `AUTO_PORT=1` would hide this and move the game to a URL the open tab is not on, so fix the cause.

**Files:**
- Modify: `tools/mcp-general/mcp-server.mjs` (the `main()` function)
- Test: `tools/mcp-general/test/lifecycle.test.mjs` (create)

**Interfaces:**
- Produces: `main()` installs `process.stdin` `end`/`close` handlers that call `shutdown()`; `shutdown()` closes the HTTP server and exits 0.

- [ ] **Step 1: Write the failing test**

```js
// SPDX-License-Identifier: GPL-3.0-only
// The MCP server must exit when its client (stdin) goes away; an orphan keeps the game port
// and makes the next session's server fail with EADDRINUSE. Needs a built engine (serve-game
// refuses to start without one) but no browser.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('../mcp-server.mjs', import.meta.url));
const PORT = 8171;
const child = spawn(process.execPath, [server], {
  env: { ...process.env, PORT: String(PORT), EXTRA: '-control', OTEL_DISABLE: '1' },
  stdio: ['pipe', 'pipe', 'pipe'],
});
let err = '';
child.stderr.on('data', (d) => { err += d; });
const up = Date.now() + 15000;
while (!/MCP server connected/.test(err) && Date.now() < up) await new Promise((r) => setTimeout(r, 100));
assert.match(err, /MCP server connected/, `server never started:\n${err}`);

child.stdin.end();   // the client goes away
const code = await Promise.race([
  new Promise((r) => child.on('exit', r)),
  new Promise((r) => setTimeout(() => r('still running'), 5000)),
]);
if (code === 'still running') child.kill('SIGKILL');
assert.equal(code, 0, 'server did not exit within 5s of stdin closing');

// And the port is free again.
await new Promise((resolve, reject) => {
  const s = createServer().once('error', reject).listen(PORT, '127.0.0.1', () => s.close(resolve));
});
console.log('PASS: lifecycle.test.mjs');
```

- [ ] **Step 2: Run it, expect FAIL**

Run: `node tools/mcp-general/test/lifecycle.test.mjs`
Expected: `AssertionError ... server did not exit within 5s of stdin closing`

- [ ] **Step 3: Implement** — in `main()`, after `await server.connect(new StdioServerTransport());`:

```js
  // An MCP stdio server lives exactly as long as its client. Without this the HTTP server
  // keeps Node alive after Claude Code closes or forks the session, and the orphan holds the
  // game port: the next session's server then dies with EADDRINUSE (live match, 2026-09-24).
  let closing = false;
  const shutdown = (why) => {
    if (closing) return;
    closing = true;
    console.error(`[mcp-general] ${why}; shutting down`);
    setTimeout(() => process.exit(0), 1000).unref();   // do not wait on open sockets
    server.close().catch(() => {}).finally(() => process.exit(0));
  };
  process.stdin.on('end', () => shutdown('client closed stdin'));
  process.stdin.on('close', () => shutdown('client closed stdin'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
```

- [ ] **Step 4: Run it, expect PASS**; run the unit suites too (the new file is picked up by the unit glob only if it has no `wire` in its name — it hasn't; it needs a built engine, so note that in its header as done above).

- [ ] **Step 5: Commit**

```bash
git add tools/mcp-general/mcp-server.mjs tools/mcp-general/test/lifecycle.test.mjs
git commit -m "fix(mcp): exit with the client so an orphan never holds the game port"
```

---

### Task 2: Configurable slow motion (`-slowmofps N`)

Today `-slowmo` / `-bridge` hard-code 8 logic fps (`GameEngine.cpp`, `setLogicTimeScaleFps(8)`). Players found the match unwatchably slow; tests need full speed.

**Files:**
- Modify: `engine/Include/Common/GlobalData.h` (next to `m_wasmSlowmoSkirmish`), `engine/Source/Common/GlobalData.cpp` (constructor), `engine/Source/Common/CommandLine.cpp` (parser + table), `engine/Source/Common/GameEngine.cpp` (the slow-mo block)

**Interfaces:**
- Produces: `Int GlobalData::m_wasmSlowmoFps` (default 8); `-slowmofps N` (1..30; 30 disables slow-mo). `-bridge` keeps implying slow-mo at the configured rate.

- [ ] **Step 1: GlobalData** — header, after `m_wasmSlowmoSkirmish`:

```cpp
	Int m_wasmSlowmoFps;					///< -slowmofps N: logic fps under slow-mo (-slowmo/-bridge). 1..30; 30 = real time. Default 8.
```

constructor, after `m_wasmSlowmoSkirmish = FALSE;`:

```cpp
	m_wasmSlowmoFps = 8;
```

- [ ] **Step 2: Parser** — in `CommandLine.cpp`, after `parseSlowmo`:

```cpp
// GeneralsX @build dx8wasm - `-slowmofps N` sets the logic rate slow-mo runs at (1..30, 30 = real
// time). Only matters with -slowmo or -bridge; alone it changes nothing.
Int parseSlowmoFps(char *args[], int num)
{
	if (num > 1)
	{
		Int fps = atoi(args[1]);
		if (fps < 1) fps = 1;
		if (fps > LOGICFRAMES_PER_SECOND) fps = LOGICFRAMES_PER_SECOND;
		TheWritableGlobalData->m_wasmSlowmoFps = fps;
		return 2;
	}
	return 1;
}
```

table, after `{ "-slowmo", parseSlowmo },`: `	{ "-slowmofps", parseSlowmoFps },`

- [ ] **Step 3: Use it** — in `GameEngine.cpp`, replace the slow-mo block's body:

```cpp
				if (TheGlobalData->m_wasmSlowmoSkirmish && TheFramePacer
				    && TheGlobalData->m_wasmSlowmoFps < LOGICFRAMES_PER_SECOND)
				{
					TheFramePacer->setLogicTimeScaleFps(TheGlobalData->m_wasmSlowmoFps);
					TheFramePacer->enableLogicTimeScale(TRUE);
					fprintf(stderr, "[BRIDGE] logic slow-mo enabled: %d fps\n", TheGlobalData->m_wasmSlowmoFps);
				}
```

- [ ] **Step 4: Build and check by hand.** `bash scripts/build-engine.sh z_generals`, then `MAP='Maps\Alpine Assault.map' EXTRA='-bridge -slowmofps 30' node scripts/serve-game.mjs`, open the page: the console must **not** show `logic slow-mo enabled`. With `EXTRA='-bridge -slowmofps 15'` it must show `logic slow-mo enabled: 15 fps`. With plain `-bridge`: `8 fps` (unchanged default).

- [ ] **Step 5: Commit (engine, then pointer)**

```bash
git -C engine/GeneralsX add -A && git -C engine/GeneralsX commit -m "feat(engine): -slowmofps N sets the slow-mo logic rate (30 = real time)"
git add engine/GeneralsX && git commit -m "feat: bump engine (-slowmofps)"
```

---

### Task 3: Shared wire-test harness + `observe` says `ready:false` until the bridge binds

Before the bind, `observe` reads player 0 (the neutral player) and the model plans from garbage. Answer `{"ready":false,...}` instead. This task also introduces the shared harness every later wire test uses.

**Files:**
- Create: `tools/mcp-general/test/lib/game-harness.mjs`
- Create: `tools/mcp-general/test/ready.wire.test.mjs`
- Modify: `engine/Source/GameLogic/ControlBridge.cpp` (`tick()` observe dispatch)

**Interfaces:**
- Produces (harness): `export async function bootGame({ extra, port, map, bootMs }) => { control, bind: {index, side}, console: string[], send(payload, budgetMs), close() }`. `send` retries transport errors until `budgetMs`. `bind` is parsed from `[BRIDGE] bound bridge player = N (side 'S', ...)`.
- Produces (engine): `observe` before the bind returns `{"ready":false,"reason":"bridge player not bound yet","frame":N}`; after the bind every snapshot carries `"ready":true` as its first key.

- [ ] **Step 1: The harness** (lifted from `opponent.wire.test.mjs`, which stays as it is):

```js
// SPDX-License-Identifier: GPL-3.0-only
// Boot the real game headless for a wire test: serve-game in-process with the given flags, a
// headless Chrome on the page over CDP, console capture, wait for the match and the bridge bind.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bridgeExtra } from './bridge-extra.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BIND_RE = /\[BRIDGE\] bound bridge player = (\d+) \(side '([^']*)'/;

export async function bootGame({ extra = '', port = 8140, map = 'Maps\\Alpine Assault.map', bootMs = 300000, waitForBind = true } = {}) {
  process.env.PORT = String(port);
  process.env.MAP = map;
  process.env.EXTRA = bridgeExtra(extra);
  process.env.GX_BUILD_DIR = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
  const { control } = await import(pathToFileURL(join(repo, 'scripts', 'serve-game.mjs')).href);

  const cdpPort = 9300 + (port % 500);
  const chrome = spawn('google-chrome', [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
    '--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu',
    '--autoplay-policy=no-user-gesture-required', '--window-size=1280,800',
    `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'wire-'))}`, 'about:blank',
  ], { stdio: 'ignore' });

  const lines = [];
  let target;
  for (let i = 0; i < 40 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json()).webSocketDebuggerUrl; } catch { await sleep(250); }
  }
  if (!target) { chrome.kill('SIGKILL'); throw new Error('chrome debug endpoint never came up'); }
  const ws = new WebSocket(target);
  let id = 0; const pending = new Map();
  const cdp = (method, params = {}, sessionId) => new Promise((res) => { const m = ++id; pending.set(m, res); ws.send(JSON.stringify({ id: m, method, params, sessionId })); });
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
    if (m.method === 'Runtime.consoleAPICalled') lines.push((m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
  };
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  await cdp('Runtime.enable', {}, sessionId);
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/` }, sessionId);

  const close = async () => { try { ws.close(); } catch {} try { chrome.kill('SIGKILL'); } catch {} await sleep(300); };
  const waitLine = async (re, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { for (const l of lines) { const m = re.exec(l); if (m) return m; } await sleep(500); }
    return null;
  };
  const send = async (payload, budgetMs = 60000) => {
    const end = Date.now() + budgetMs; let last;
    while (Date.now() < end) { try { return await control.send(payload); } catch (e) { last = e; await sleep(1000); } }
    throw new Error(`${payload.op} never answered within ${budgetMs}ms: ${last && last.message}`);
  };

  if (!(await waitLine(/\[BRIDGE\]\s+\d+\s+regions derived/, bootMs))) { await close(); throw new Error(`match never loaded; last console:\n${lines.slice(-15).join('\n')}`); }
  let bind = null;
  if (waitForBind) {
    const m = await waitLine(BIND_RE, 120000);
    if (!m) { await close(); throw new Error(`bridge never bound; last console:\n${lines.slice(-15).join('\n')}`); }
    bind = { index: Number(m[1]), side: m[2] };
  }
  return { control, bind, console: lines, send, close, waitLine };
}
```

- [ ] **Step 2: Failing test** `ready.wire.test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// observe must say ready:false until the bridge binds, then ready:true for the bound player.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';

const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8141, waitForBind: false });
let failure;
try {
  const early = await g.send({ op: 'observe', args: {} });
  const bound = g.console.some((l) => /bound bridge player/.test(l));
  if (!bound) {
    assert.equal(early.ready, false, `observe before the bind must be ready:false, got ${JSON.stringify(early).slice(0, 200)}`);
    assert.equal(early.self, undefined, 'a not-ready reply must not carry a player snapshot');
  }
  const m = await g.waitLine(/\[BRIDGE\] bound bridge player = (\d+) \(side '([^']*)'/, 120000);
  assert.ok(m, 'bridge never bound');
  const late = await g.send({ op: 'observe', args: {} });
  assert.equal(late.ready, true);
  assert.equal(late.self.faction, m[2], 'after the bind observe reports the bound player');
  console.log(`ok — ready:false before bind (${!bound ? 'observed' : 'bind was already done; early branch skipped'}), ready:true after`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
```

- [ ] **Step 3: Run it, expect FAIL** (`observe after the bind` has no `ready` key): `node tools/mcp-general/test/ready.wire.test.mjs`

- [ ] **Step 4: Implement** — in `ControlBridge::tick()`, replace the `observe` branch:

```cpp
    if (op == "observe") {
      if (m_bridgePlayerIndex < 0) {
        // Before the bind the only player we could read is index 0, the neutral player. Say so
        // rather than hand the model someone else's cash, base and fog.
        AsciiString nr;
        nr.format("{\"ready\":false,\"reason\":\"bridge player not bound yet\",\"frame\":%u}",
                  (unsigned)TheGameLogic->getFrame());
        result = nr;
      } else {
        result = observe(m_bridgePlayerIndex);
        if (result.isEmpty()) result = "{\"ready\":false,\"reason\":\"bound player not found\"}";
      }
    }
```

and in `observe()` make `ready` the first key: change the opening `tmp.format("{\"frame\":%u,...` to `tmp.format("{\"ready\":true,\"frame\":%u,...`.

- [ ] **Step 5: Update `mcp-server.mjs` `wait`** so a not-ready observe does not crash it: `frame: obs ? obs.frame : undefined` already copes (`frame` is present in both shapes). No change needed; confirm by reading it.

- [ ] **Step 6: Rebuild Release, run the test, expect PASS.** `BUILD_TYPE=Release bash scripts/build-engine.sh z_generals && node tools/mcp-general/test/ready.wire.test.mjs`. Run `observe.wire.test.mjs` too: it waits only for `regions derived`, so if it now gets `ready:false` it must be changed to wait for the bind line (use `bootGame`).

- [ ] **Step 7: Commit** engine then parent (harness + test + any `observe.wire` fix):

```bash
git -C engine/GeneralsX add -A && git -C engine/GeneralsX commit -m "feat(bridge): observe says ready:false until the bridge binds"
git add engine/GeneralsX tools/mcp-general/test && git commit -m "test: shared wire harness; observe is ready:false before the bind"
```

---

### Task 4: Real `under_attack`, who is attacking, and losses since the last look

The live match lost its Power Plant and dozer while `under_attack` said `false` — it was a constant. The engine tracks the last frame a player was attacked (`Player::getAttackedFrame()`), by whom (`Player::getAttackedBy(i)`), and cumulative counters (`Player::getScoreKeeper()`).

**Files:**
- Modify: `engine/Include/GameLogic/ControlBridge.h`, `engine/Source/GameLogic/ControlBridge.cpp` (`observe()`, `init()`)
- Test: `tools/mcp-general/test/combat-awareness.wire.test.mjs` (create)

**Interfaces:**
- Produces in the snapshot:
  - `self.under_attack` (bool): attacked within the last 10 game seconds.
  - `self.last_attacked_seconds_ago` (number or `null` if never).
  - `self.attacked_by` (array of player indices that have attacked us).
  - `losses`: `{ "units_lost", "buildings_lost", "units_destroyed", "buildings_destroyed", "units_built", "buildings_built" }` cumulative, and `losses_since_last_observe` with the same keys as deltas.
- Produces in `ControlBridge`: `struct LossCounters { Int unitsLost, buildingsLost, unitsDestroyed, buildingsDestroyed, unitsBuilt, buildingsBuilt; }; LossCounters m_lastLosses; Bool m_haveLastLosses;` reset in `init()`.

- [ ] **Step 1: Failing test** — a hard AI opponent will attack the bridge AI within a few game minutes at full speed:

```js
// SPDX-License-Identifier: GPL-3.0-only
// When the bridge player loses something, observe must have said under_attack:true around it,
// and the loss must show up in losses/losses_since_last_observe. Hard AI, real time, no -stress
// (OPEN-ITEMS §HEAP). Long: up to ~12 minutes.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';

const g = await bootGame({ extra: '-bridge -aidifficulty hard -slowmofps 30', port: 8142 });
let failure;
try {
  const first = await g.send({ op: 'observe', args: {} });
  assert.equal(first.ready, true);
  for (const k of ['units_lost', 'buildings_lost', 'units_destroyed', 'buildings_destroyed', 'units_built', 'buildings_built'])
    assert.equal(typeof first.losses[k], 'number', `losses.${k} missing`);
  assert.equal(typeof first.self.under_attack, 'boolean');

  let sawAttack = false, sawLoss = false, lossWhileAttacked = false, deltaSum = 0;
  const end = Date.now() + 12 * 60 * 1000;
  while (Date.now() < end && !(sawLoss && lossWhileAttacked)) {
    await new Promise((r) => setTimeout(r, 3000));
    const o = await g.send({ op: 'observe', args: {} });
    const d = o.losses_since_last_observe;
    deltaSum += d.units_lost + d.buildings_lost;
    if (o.self.under_attack) sawAttack = true;
    if (d.units_lost + d.buildings_lost > 0) {
      sawLoss = true;
      if (o.self.under_attack) lossWhileAttacked = true;
      assert.ok(o.self.attacked_by.length > 0, 'a loss with no attacker recorded');
      assert.ok(o.self.last_attacked_seconds_ago !== null && o.self.last_attacked_seconds_ago <= 10);
    }
  }
  assert.ok(sawLoss, 'the hard AI never killed anything of ours in 12 minutes — cannot test');
  assert.ok(sawAttack && lossWhileAttacked, 'lost units/buildings while under_attack never said true');
  const last = await g.send({ op: 'observe', args: {} });
  assert.equal(last.losses.units_lost + last.losses.buildings_lost, deltaSum + last.losses_since_last_observe.units_lost + last.losses_since_last_observe.buildings_lost,
    'the deltas do not add up to the cumulative counters');
  console.log('ok — under_attack, attacked_by and losses track a real attack');
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
```

(The delta-sum check holds because the first observe establishes the baseline; the first reply's deltas equal its cumulative values, so `deltaSum` starts at 0 for the loop and the cumulative-at-start is subtracted implicitly by starting from `first`. If the first reply already shows losses, adjust by adding `first.losses_since_last_observe` — see Step 3's baseline rule.)

- [ ] **Step 2: Run, expect FAIL** (`losses` undefined).

- [ ] **Step 3: Implement.** Header — add inside the class:

```cpp
private:
  struct LossCounters { Int unitsLost, buildingsLost, unitsDestroyed, buildingsDestroyed, unitsBuilt, buildingsBuilt; };
  LossCounters m_lastLosses = {0,0,0,0,0,0};
  Bool m_haveLastLosses = false;
```

`init()` — after `m_bridgePlayerIndex = -1;`: `m_haveLastLosses = false;`

`observe()` — needs `#include "Common/ScoreKeeper.h"` at the top. Replace the fixed `\"under_attack\":false}` in the `self` object with real values, and append `losses` before `map`:

```cpp
  // Combat state (live match 2026-09-24: the base was dismantled while this said false).
  const UnsignedInt now = TheGameLogic->getFrame();
  const UnsignedInt atk = me->getAttackedFrame();
  const Bool everAttacked = atk != 0;
  const Real agoSec = everAttacked ? (Real)(now - atk) / LOGICFRAMES_PER_SECOND : -1.0f;
  const Bool underAttack = everAttacked && agoSec <= 10.0f;
  AsciiString attackers = "[";
  for (Int pi = 0, n = 0; pi < ThePlayerList->getPlayerCount(); ++pi) {
    if (pi == playerIndex || !me->getAttackedBy(pi)) continue;
    AsciiString one; one.format("%s%d", n++ ? "," : "", pi); attackers.concat(one);
  }
  attackers.concat("]");
```

and the `self` format becomes:

```cpp
  tmp.format("\",\"cash\":%u,\"power\":{\"produced\":%d,\"consumed\":%d,\"surplus\":%d},"
             "\"under_attack\":%s,\"last_attacked_seconds_ago\":",
             (unsigned)cash, produced, consumed, surplus, underAttack ? "true" : "false");
  j.concat(tmp);
  if (everAttacked) { tmp.format("%.1f", agoSec); j.concat(tmp); } else j.concat("null");
  j.concat(",\"attacked_by\":"); j.concat(attackers); j.concat("}");
```

losses, right before `// map — named regions`:

```cpp
  ScoreKeeper* sk = me->getScoreKeeper();
  LossCounters cur = { sk->getTotalUnitsLost(), sk->getTotalBuildingsLost(), sk->getTotalUnitsDestroyed(),
                       sk->getTotalBuildingsDestroyed(), sk->getTotalUnitsBuilt(), sk->getTotalBuildingsBuilt() };
  // Baseline rule: the first observe after a bind reports deltas equal to the cumulative values,
  // so summing every reply's deltas always reproduces the cumulative counters.
  const LossCounters base = m_haveLastLosses ? m_lastLosses : LossCounters{0,0,0,0,0,0};
  tmp.format(",\"losses\":{\"units_lost\":%d,\"buildings_lost\":%d,\"units_destroyed\":%d,"
             "\"buildings_destroyed\":%d,\"units_built\":%d,\"buildings_built\":%d}",
             cur.unitsLost, cur.buildingsLost, cur.unitsDestroyed, cur.buildingsDestroyed, cur.unitsBuilt, cur.buildingsBuilt);
  j.concat(tmp);
  tmp.format(",\"losses_since_last_observe\":{\"units_lost\":%d,\"buildings_lost\":%d,\"units_destroyed\":%d,"
             "\"buildings_destroyed\":%d,\"units_built\":%d,\"buildings_built\":%d}",
             cur.unitsLost - base.unitsLost, cur.buildingsLost - base.buildingsLost,
             cur.unitsDestroyed - base.unitsDestroyed, cur.buildingsDestroyed - base.buildingsDestroyed,
             cur.unitsBuilt - base.unitsBuilt, cur.buildingsBuilt - base.buildingsBuilt);
  j.concat(tmp);
  m_lastLosses = cur; m_haveLastLosses = true;
```

`observe()` is not `const`, so updating members is fine. `wait` in the MCP server calls `observe` too; its deltas then belong to the `wait` reply, which is why Task 10 returns the full snapshot from `wait`.

Fix the test's delta-sum check to the baseline rule: initialise `deltaSum` with `first.losses_since_last_observe.units_lost + first.losses_since_last_observe.buildings_lost` and compare `last.losses...` to `deltaSum + last.losses_since_last_observe...`.

- [ ] **Step 4: Rebuild Release; run; expect PASS.** Run `observe.wire` and `opponent.wire` again (the snapshot grew; they must still pass).

- [ ] **Step 5: Commit** (engine, then parent with the test).

---

### Task 5: `threats_near_me` — visible enemies near our base

**Files:** Modify `ControlBridge.cpp` (`observe()`, the `enemy` loop and a new accumulator); Test: extend `combat-awareness.wire.test.mjs`.

**Interfaces:**
- Produces: each `enemy.players[i].threats_near_me` = `[{"type":"<template>","count":N}]`, only enemies **currently visible** to us and within 500 world units of any of our structures. Sorted by count, descending.

- [ ] **Step 1: Extend the test** — inside the loop, when `o.self.under_attack` is true, collect `o.enemy.players.flatMap((p) => p.threats_near_me)`; after the loop assert at least one attack moment had a non-empty threat list:

```js
    if (o.self.under_attack && o.enemy.players.some((p) => p.threats_near_me.length > 0)) sawThreat = true;
    // ... after the loop:
  assert.ok(sawThreat, 'under attack, yet no visible enemy was ever reported near our base');
```

(declare `let sawThreat = false;` with the others).

- [ ] **Step 2: Run, expect FAIL.**

- [ ] **Step 3: Implement** — collect our structure positions once per observe, then filter the enemy iteration. In the anonymous namespace:

```cpp
struct StructPosAccum { std::vector<Coord3D> pos; };
void structPosCb(Object* obj, void* ud)
{
  if (obj && obj->isKindOf(KINDOF_STRUCTURE)) ((StructPosAccum*)ud)->pos.push_back(*obj->getPosition());
}
```

extend `EnemyAccum` with `const std::vector<Coord3D>* myStructures; std::vector<CountEntry> threats;` and at the end of `enemyObjectCb` (after the fog gate has passed and the object is not a structure):

```cpp
  if (a->myStructures && !obj->isKindOf(KINDOF_STRUCTURE)) {
    const Coord3D* p = obj->getPosition();
    for (const Coord3D& s : *a->myStructures) {
      const Real dx = p->x - s.x, dy = p->y - s.y;
      if (dx * dx + dy * dy <= 500.0f * 500.0f) { bumpCount(a->threats, nm); break; }
    }
  }
```

In `observe()`, before the enemy loop: `StructPosAccum mine; me->iterateObjects(structPosCb, &mine);` and set `ea.myStructures = &mine.pos;`. Replace the fixed `\"threats_near_me\":[]` with a list written from `ea.threats` (sort by count first):

```cpp
    std::sort(ea.threats.begin(), ea.threats.end(), [](const CountEntry& a, const CountEntry& b){ return a.count > b.count; });
    tmp.format("},\"visible_objects\":%d,\"threats_near_me\":[", ea.visibleObjects);
    j.concat(tmp);
    for (size_t t = 0; t < ea.threats.size(); ++t) {
      if (t) j.concat(',');
      j.concat("{\"type\":\""); jsonEscape(j, ea.threats[t].name.str());
      AsciiString c; c.format("\",\"count\":%d}", ea.threats[t].count); j.concat(c);
    }
    j.concat("]}");
```

(`#include <algorithm>` at the top.) 500 world units ≈ 50 map cells — a base's footprint; tune once, record the value in `LLM-GENERAL.md`.

- [ ] **Step 4: Rebuild, run, expect PASS. Step 5: Commit.**

---

### Task 6: The match result — `match: ongoing | won | lost`

**Files:** Modify `ControlBridge.cpp` (`observe()`); Test: `tools/mcp-general/test/match-state.wire.test.mjs` (create).

**Interfaces:** Produces `match` from `TheVictoryConditions` (`GameLogic/VictoryConditions.h`): `"won"` if `hasAchievedVictory(me)`, `"lost"` if `hasBeenDefeated(me)`, else `"ongoing"`.

- [ ] **Step 1: Test.** Winning or losing on demand is not reliable, so the test proves the field is live, not constant: at start it must be `"ongoing"`; then it plays until one side is gone or 20 minutes pass, and asserts that if either the enemy list is empty of structures *and* units the bridge reports `won`, or our `structures` is empty and `army.total` is 0 the bridge reports `lost`. If neither happens in 20 minutes the test **skips with exit 0 and says so** — it must not pass silently as "proved".

```js
// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -aidifficulty hard -slowmofps 30', port: 8143 });
let failure, verdict = 'SKIP: the match did not end within 20 minutes; match field only proved "ongoing"';
try {
  let o = await g.send({ op: 'observe', args: {} });
  assert.equal(o.match, 'ongoing');
  const end = Date.now() + 20 * 60 * 1000;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 5000));
    o = await g.send({ op: 'observe', args: {} });
    const iAmGone = Object.keys(o.structures).length === 0 && o.army.total === 0;
    if (iAmGone) { assert.equal(o.match, 'lost', 'no structures and no army, yet match is not "lost"'); verdict = 'ok — reported lost when wiped out'; break; }
    if (o.match !== 'ongoing') { verdict = `ok — match ended: ${o.match}`; break; }
  }
  console.log(verdict);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
```

- [ ] **Step 2: Run, expect FAIL** (the field is the constant `"ongoing"` — the test passes the first assert and then, when we are wiped out, fails on `"lost"`; if the match does not end it SKIPs, which is acceptable for a FAIL-first check only if Step 3's code is reviewed against it).

- [ ] **Step 3: Implement** — `#include "GameLogic/VictoryConditions.h"`; before formatting the top line:

```cpp
  const char* match = "ongoing";
  if (TheVictoryConditions) {
    if (TheVictoryConditions->hasAchievedVictory(me)) match = "won";
    else if (TheVictoryConditions->hasBeenDefeated(me)) match = "lost";
  }
```

and use it: `tmp.format("{\"ready\":true,\"frame\":%u,\"speed\":%.2f,\"match\":\"%s\",\"self\":{\"faction\":\"", (unsigned)TheGameLogic->getFrame(), 1.0f, match);`

- [ ] **Step 4: Rebuild, run, record the verdict line. Step 5: Commit.**

---

### Task 7: The production queue

**Files:** Modify `ControlBridge.cpp` (`observe()`); Test: `tools/mcp-general/test/production.wire.test.mjs` (create).

**Interfaces:** Produces `production` = `[{"factory":"<template>","item":"<template or upgrade>","kind":"unit|upgrade","percent":0..100,"remaining":N}]` from every own object's `ProductionUpdateInterface` (`firstProduction`/`nextProduction`; `ProductionEntry::getProductionObject()`, `getProductionUpgrade()`, `getPercentComplete()`, `getProductionQuantityRemaining()`).

- [ ] **Step 1: Test** — within 5 game minutes at full speed the AI queues units; assert some snapshot has a non-empty `production` whose `factory` is one of our `structures` keys and `percent` within 0..100.

```js
// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8144 });
let failure;
try {
  let seen;
  const end = Date.now() + 5 * 60 * 1000;
  while (Date.now() < end && !seen) {
    const o = await g.send({ op: 'observe', args: {} });
    if (o.production.length) seen = o;
    else await new Promise((r) => setTimeout(r, 3000));
  }
  assert.ok(seen, 'production stayed empty for 5 minutes while the AI was building');
  for (const p of seen.production) {
    assert.ok(p.factory in seen.structures, `factory ${p.factory} is not one of our structures`);
    assert.ok(p.percent >= 0 && p.percent <= 100, `percent out of range: ${p.percent}`);
    assert.ok(['unit', 'upgrade'].includes(p.kind));
  }
  console.log(`ok — production reports ${seen.production.length} queued item(s): ${JSON.stringify(seen.production[0])}`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
```

- [ ] **Step 2: Run, expect FAIL.**

- [ ] **Step 3: Implement** — `#include "GameLogic/Module/ProductionUpdate.h"`; accumulator in the anonymous namespace:

```cpp
struct ProdAccum { AsciiString json; Int n; };
void prodCb(Object* obj, void* ud)
{
  ProdAccum* a = (ProdAccum*)ud;
  ProductionUpdateInterface* pu = obj ? obj->getProductionUpdateInterface() : NULL;
  if (!pu) return;
  for (const ProductionEntry* e = pu->firstProduction(); e; e = pu->nextProduction(e)) {
    const Bool isUnit = e->getProductionObject() != NULL;
    const AsciiString item = isUnit ? e->getProductionObject()->getName()
                                    : (e->getProductionUpgrade() ? e->getProductionUpgrade()->getUpgradeName() : AsciiString("unknown"));
    if (a->n++) a->json.concat(',');
    a->json.concat("{\"factory\":\""); jsonEscape(a->json, obj->getTemplate()->getName().str());
    a->json.concat("\",\"item\":\""); jsonEscape(a->json, item.str());
    AsciiString t; t.format("\",\"kind\":\"%s\",\"percent\":%d,\"remaining\":%d}",
                            isUnit ? "unit" : "upgrade", (Int)e->getPercentComplete(), e->getProductionQuantityRemaining());
    a->json.concat(t);
  }
}
```

(`UpgradeTemplate::getUpgradeName()` — verify the accessor name in `Include/Common/Upgrade.h` before building; if it differs, use that header's name accessor.) In `observe()`, replace `j.concat(",\"production\":[]");` with:

```cpp
  ProdAccum pa; pa.n = 0; me->iterateObjects(prodCb, &pa);
  j.concat(",\"production\":["); j.concat(pa.json); j.concat("]");
```

- [ ] **Step 4: Rebuild, run, expect PASS. Step 5: Commit.**

---

### Task 8: Semantic regions — `my_base`, `enemy_start_N`

~250 raw waypoint names left the model guessing where the enemy lives. Start positions are public knowledge in an RTS (shown on the map-select screen), so exposing them is fair.

**Files:** Modify `ControlBridge.{h,cpp}` (`init()`, `observe()`, `regionByName()`); Test: `tools/mcp-general/test/regions.wire.test.mjs` (create).

**Interfaces:**
- Produces: `map.regions` starts with `"my_base"` and `"enemy_start_1"`, `"enemy_start_2"`, … (every `Player_N_Start` waypoint other than ours), then the raw names. `attack`/`scout` accept those aliases.
- `my_base` = the `Player_N_Start` waypoint nearest our command center (`KINDOF_COMMANDCENTER`), resolved lazily on first use after the bind and cached in `m_myStart` (index into `m_starts`; -1 unresolved; reset in `init()`).

- [ ] **Step 1: Test**

```js
// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8145 });
let failure;
try {
  const o = await g.send({ op: 'observe', args: {} });
  assert.equal(o.map.regions[0], 'my_base');
  const enemyStarts = o.map.regions.filter((r) => /^enemy_start_\d+$/.test(r));
  assert.ok(enemyStarts.length >= 1, `no enemy_start_N aliases: ${o.map.regions.slice(0, 5)}`);
  const s = await g.send({ op: 'scout', args: { region: enemyStarts[0] } }, 180000);
  assert.ok(s.accepted === true || s.reason === 'no scoutable unit available', `scout rejected the alias: ${JSON.stringify(s)}`);
  if (s.accepted) assert.equal(s.region, enemyStarts[0]);
  console.log(`ok — regions start with my_base + ${enemyStarts.length} enemy start(s); scout accepted ${enemyStarts[0]}`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
```

- [ ] **Step 2: Run, expect FAIL.**

- [ ] **Step 3: Implement.** Header, private: `std::vector<BridgeRegion> m_starts; Int m_myStart = -1; void resolveMyStart(Player* me);`. `init()`: after building `m_regions`, collect starts:

```cpp
  m_starts.clear(); m_myStart = -1;
  for (Int n = 1; n <= MAX_PLAYER_COUNT; ++n) {
    AsciiString wn; wn.format("Player_%d_Start", n);
    for (const BridgeRegion& r : m_regions) if (r.name == wn) { m_starts.push_back(r); break; }
  }
```

`resolveMyStart`:

```cpp
void ControlBridge::resolveMyStart(Player* me)
{
  if (m_myStart >= 0 || m_starts.empty() || !me) return;
  struct CC { Coord3D p; Bool found; } cc = { {0,0,0}, FALSE };
  me->iterateObjects([](Object* o, void* ud) {
    CC* c = (CC*)ud;
    if (!c->found && o && o->isKindOf(KINDOF_COMMANDCENTER)) { c->p = *o->getPosition(); c->found = TRUE; }
  }, &cc);
  if (!cc.found) return;   // try again next observe
  Real best = 1e30f;
  for (size_t i = 0; i < m_starts.size(); ++i) {
    const Real dx = m_starts[i].center.x - cc.p.x, dy = m_starts[i].center.y - cc.p.y, d = dx*dx + dy*dy;
    if (d < best) { best = d; m_myStart = (Int)i; }
  }
}
```

(A captureless lambda converts to the `ObjectIterateFunc` function pointer.) In `observe()`, call `resolveMyStart(me);` and write the aliases before the raw names:

```cpp
  j.concat(",\"map\":{\"regions\":[");
  Bool firstR = TRUE;
  if (m_myStart >= 0) { j.concat("\"my_base\""); firstR = FALSE; }
  for (size_t i = 0, e = 1; i < m_starts.size(); ++i) {
    if ((Int)i == m_myStart) continue;
    AsciiString a; a.format("%s\"enemy_start_%u\"", firstR ? "" : ",", (unsigned)e++); j.concat(a); firstR = FALSE;
  }
  for (const BridgeRegion& r : m_regions) { ... unchanged ... }
```

`regionByName`: before the raw lookup, map aliases:

```cpp
  if (n == "my_base") return m_myStart >= 0 ? &m_starts[m_myStart] : NULL;
  if (n.startsWith("enemy_start_")) {
    Int want = atoi(n.str() + 12), e = 0;
    for (size_t i = 0; i < m_starts.size(); ++i) { if ((Int)i == m_myStart) continue; if (++e == want) return &m_starts[i]; }
    return NULL;
  }
```

`regionByName` returns a pointer to a `BridgeRegion` whose `name` is `Player_N_Start`; `attack`/`scout` echo `region->name` in their replies — change those two echoes to echo the **requested** name, so the test's `s.region === enemyStarts[0]` holds.

- [ ] **Step 4: Rebuild, run, expect PASS. Step 5: Commit.**

---

### Task 9: Honest outcomes — `effect`, plus `build_now` / `train_now`

`accepted:true` today means "recorded", not "happened". The priority tools nudge the AI, which acts on its own schedule; the report correctly found no way to tell "queued" from "recorded and ignored". Two fixes: every write reply says what kind of effect it had, and two direct ops use the same forwarders the map script engine uses (`Player::buildSpecificBuilding`, `Player::buildSpecificTeam`).

**Files:**
- Modify: `ControlBridge.cpp` (`apply()`: every accepted reply; two new ops; `tick()` dispatch list), `tools/mcp-general/tools.mjs`, `tools/mcp-general/test/tools-list.test.mjs` (count 6 → 8), `tools/mcp-general/test/tools-forward.test.mjs`
- Test: `tools/mcp-general/test/build-now.wire.test.mjs` (create)

**Interfaces:**
- Every accepted write reply gains `"effect"`:
  - `set_build_list`, `set_team_priorities` → `"priority_changed"` ("the AI will act on this on its own schedule; nothing is guaranteed to start now").
  - `attack`, `scout` → `"units_ordered"` (orders were given to units this frame).
  - `build_now`, `train_now` → `"requested_now"` (the AI was told to start it as soon as it can; confirm with `production` / `structures`).
- New op `build_now`, args `{structure: <role>}` → reply `{accepted, effect, template}`. Template resolution: the first node of the bound player's build list matching the role (`templateMatchesRequest`); if none, `{accepted:false, reason:"<role> is not in this faction's build list"}`.
- New op `train_now`, args `{unit: <role>}` → reply `{accepted, effect, team}`. Resolution: the first of the player's team prototypes with a unit slot matching the role (`unitTemplateMatchesRequest`, same walk as `set_team_priorities`); else `{accepted:false, reason:"no team trains <role>"}`.
- MCP tools `build_now` (`structure`: enum = the `set_build_priorities` item enum) and `train_now` (`unit`: enum = the `set_team_priorities` unit enum), both `op` = same name.

- [ ] **Step 1: Unit tests first** — `tools-list.test.mjs`: expected tool count 8 and names include `build_now`, `train_now`. `tools-forward.test.mjs`: add

```js
await call('build_now', { structure: 'power_plant' });
assert.deepEqual(sent.at(-1), { op: 'build_now', args: { structure: 'power_plant' } });
await call('train_now', { unit: 'crusader_tank' });
assert.deepEqual(sent.at(-1), { op: 'train_now', args: { unit: 'crusader_tank' } });
```

`validate.test.mjs`: `bad('build_now', { structure: 'castle' }, /must be one of/);`. Run the unit suites: FAIL.

- [ ] **Step 2: Tools** — in `tools.mjs`, pull the two enums into constants used by both old and new tools (`const STRUCTURES = [...]`, `const UNITS = [...]`), and add:

```js
  {
    name: 'build_now',
    op: 'build_now',
    description:
      'Tell your builders to start one structure as soon as they can, ahead of the build ' +
      'plan. Use when you need something specific now (a power plant when power is negative, ' +
      'a war factory to switch to tanks). The result names the template that was requested; ' +
      'confirm it in the next get_game_state (production / structures) — requested is not built.',
    inputSchema: { type: 'object', properties: { structure: { type: 'string', enum: STRUCTURES } }, required: ['structure'], additionalProperties: false },
  },
  {
    name: 'train_now',
    op: 'train_now',
    description:
      'Train one squad containing this unit role right away, ahead of the team priorities. ' +
      'Roles map to your faction (crusader_tank = your main battle tank, and so on). Confirm in ' +
      'the next get_game_state production list.',
    inputSchema: { type: 'object', properties: { unit: { type: 'string', enum: UNITS } }, required: ['unit'], additionalProperties: false },
  },
```

and append to the `set_build_priorities` and `set_team_priorities` descriptions: `' This changes a PRIORITY: the AI acts on it on its own schedule, so the reply\'s effect is "priority_changed", not a confirmation that anything started. Use build_now / train_now for "now".'`

Run unit suites: PASS.

- [ ] **Step 3: Wire test (failing)**

```js
// SPDX-License-Identifier: GPL-3.0-only
// build_now must lead to that structure being produced; effect fields must be present.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8146 });
let failure;
try {
  const before = await g.send({ op: 'observe', args: {} });
  const r = await g.send({ op: 'build_now', args: { structure: 'barracks' } });
  assert.equal(r.accepted, true, JSON.stringify(r));
  assert.equal(r.effect, 'requested_now');
  const tmpl = r.template;
  const had = before.structures[tmpl] || 0;
  let built = false;
  const end = Date.now() + 4 * 60 * 1000;
  while (Date.now() < end && !built) {
    await new Promise((res) => setTimeout(res, 5000));
    const o = await g.send({ op: 'observe', args: {} });
    built = (o.structures[tmpl] || 0) > had || o.production.some((p) => p.item === tmpl);
  }
  assert.ok(built, `build_now ${tmpl}: never appeared in structures or production within 4 minutes`);
  const p = await g.send({ op: 'set_build_list', args: { order: ['power_plant'] } });
  assert.equal(p.effect, 'priority_changed');
  console.log(`ok — build_now ${tmpl} was built/queued; effects reported`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
```

(Barracks, not power plant: a second barracks is a visible count change; the AI builds power plants on its own anyway, which would let the test pass without `build_now` doing anything.)

- [ ] **Step 4: Engine** — in `tick()`, extend the write-op list: `op == "build_now" || op == "train_now"`. In `apply()`, add before the final `unknown apply op`:

```cpp
  if (op == "build_now" || op == "train_now") {
    const Bool building = op == "build_now";
    AsciiString want;
    const char* argsVal = jsonFindValue(req, "args");
    if (argsVal && *argsVal == '{') {
      const char* argsEnd = jsonMatchBracket(argsVal);
      if (argsEnd) jsonReadStrIn(argsVal, argsEnd, building ? "structure" : "unit", want);
    }
    if (want.isEmpty())
      return building ? "{\"accepted\":false,\"reason\":\"missing args.structure\"}"
                      : "{\"accepted\":false,\"reason\":\"missing args.unit\"}";
    Player* p = (ThePlayerList && m_bridgePlayerIndex >= 0) ? ThePlayerList->getNthPlayer(m_bridgePlayerIndex) : NULL;
    if (!p) return "{\"accepted\":false,\"reason\":\"bridge player not bound yet\"}";

    AsciiString result;
    if (building) {
      AsciiString tmpl;
      for (BuildListInfo* n = p->getBuildList(); n && tmpl.isEmpty(); n = n->getNext())
        if (templateMatchesRequest(n->getTemplateName().str(), want)) tmpl = n->getTemplateName();
      if (tmpl.isEmpty()) {
        result = "{\"accepted\":false,\"reason\":\""; jsonEscape(result, want.str());
        result.concat(" is not in this faction's build list\"}");
        return result;
      }
      p->buildSpecificBuilding(tmpl);
      result = "{\"accepted\":true,\"effect\":\"requested_now\",\"template\":\""; jsonEscape(result, tmpl.str()); result.concat("\"}");
    } else {
      TeamPrototype* hit = NULL;
      for (TeamPrototype* proto : *p->getPlayerTeams()) {
        const TeamTemplateInfo* ti = proto ? proto->getTemplateInfo() : NULL;
        if (!ti) continue;
        for (Int u = 0; u < ti->m_numUnitsInfo && !hit; ++u)
          if (unitTemplateMatchesRequest(ti->m_unitsInfo[u].unitThingName.str(), want)) hit = proto;
        if (hit) break;
      }
      if (!hit) {
        result = "{\"accepted\":false,\"reason\":\"no team trains "; jsonEscape(result, want.str()); result.concat("\"}");
        return result;
      }
      p->buildSpecificTeam(hit);
      result = "{\"accepted\":true,\"effect\":\"requested_now\",\"team\":\""; jsonEscape(result, hit->getName().str()); result.concat("\"}");
    }
    return result;
  }
```

(Check `getPlayerTeams()` returns `const std::list<TeamPrototype*>*` — it is how `hasProductionTeams` walks them; mirror its exact loop and types.) Add `\"effect\":\"priority_changed\",` after `{\"accepted\":true,` in the `set_build_list` and `set_team_priorities` success replies, and `\"effect\":\"units_ordered\",` in `attack` and `scout`.

- [ ] **Step 5: Rebuild, run the wire test and the existing `set-build-list`, `set-team-priorities`, `attack`, `scout` wire tests (they only check `accepted`; must still pass). Step 6: Commit.**

---

### Task 10: `wait` counts game time and returns the snapshot

Under slow-mo `wait(10)` slept 10 real seconds = 2.5 game seconds. And `wait`'s internal observe consumed the loss deltas (Task 4) without showing them. Fix both: sleep until the **game** clock advanced, and return the full snapshot.

**Files:** Modify `tools/mcp-general/mcp-server.mjs` (the `wait` branch), `tools/mcp-general/tools.mjs` (`wait` description), `tools/mcp-general/test/tools-forward.test.mjs`.

**Interfaces:** `wait(seconds)` → `{accepted:true, waited_game_seconds, wall_seconds, state:<observe snapshot>}`. Polls `observe` every 500 ms until `frame >= start + seconds*30`, or 120 s wall time (then `waited_game_seconds` says how far it got).

- [ ] **Step 1: Test** — in `tools-forward.test.mjs`, make the mock's observe frame advance by 30 per call, and replace the `wait` assertions:

```js
let frame = 1000;
// in the mock: return msg.op === 'observe' ? { ready: true, frame: (frame += 30) } : { accepted: true, echoOp: msg.op };
const waitRes = await call('wait', { seconds: 2 });
assert.equal(waitRes.accepted, true);
assert.ok(waitRes.waited_game_seconds >= 2, `waited ${waitRes.waited_game_seconds} game s`);
assert.equal(waitRes.state.ready, true, 'wait must return the snapshot it ended on');
```

Run: FAIL.

- [ ] **Step 2: Implement** — replace the `wait` branch:

```js
      if (tool.name === 'wait') {
        // Game time, not wall time: under slow-mo, wall seconds are a fraction of game seconds.
        // Return the final snapshot: its losses_since_last_observe would otherwise be lost.
        const seconds = args.seconds ?? 5;
        const FPS = 30, WALL_CAP_MS = 120_000, t0 = Date.now();
        let obs = await control.send({ op: 'observe', args: {} });
        const start = obs.frame;
        while (obs.frame - start < seconds * FPS && Date.now() - t0 < WALL_CAP_MS) {
          await new Promise((r) => setTimeout(r, 500));
          obs = await control.send({ op: 'observe', args: {} });
        }
        result = { accepted: true, waited_game_seconds: (obs.frame - start) / FPS,
                   wall_seconds: (Date.now() - t0) / 1000, state: obs };
      }
```

Note the Task 4 interaction: each internal observe advances the loss baseline, so the returned snapshot's `losses_since_last_observe` only covers the last 500 ms. Make the MCP side accumulate them: sum `losses_since_last_observe` over every internal observe into `state.losses_since_last_observe` before returning (keys from Task 4).

- [ ] **Step 3: Update the `wait` description** in `tools.mjs`: "Advance the GAME clock by this many game seconds (under slow motion this takes longer in real time). Returns the full game state at the end, including everything lost or built meanwhile." Run unit suites: PASS.

- [ ] **Step 4: Commit.**

---

### Task 11: Teach the model; update the docs

**Files:** `tools/mcp-general/prompts/general-system.md`, `docs/LLM-GENERAL.md` (§3 flags, §5 tools and snapshot, §9 cost table unchanged, §12, §13), `docs/PLAY-WITH-AN-LLM.md` (use Release; `-slowmofps`), `docs/OPEN-ITEMS.md` (§LG: close observe-before-bind; add the live-match items closed here), `tools/mcp-general/AGENT.md` (8 tools).

- [ ] **Step 1: System prompt** — add a section:

```markdown
## Reading the situation

- `ready:false` means the match is still starting — `wait` and look again.
- `self.under_attack` / `last_attacked_seconds_ago` / `attacked_by` are real. When under
  attack, check `enemy.players[*].threats_near_me` for what is at your base, then respond:
  `train_now` a counter, `build_now` a defense, or pull the army back with `attack my_base`.
- `losses_since_last_observe` is what you lost (and killed) since your last look. `wait`
  returns the state at the end of the wait, with everything that happened meanwhile.
- `match` is `ongoing`, `won` or `lost`. Stop when it is not `ongoing`.
- `production` is what your factories are building right now.

## Knowing what your orders did

- `set_build_priorities` / `set_team_priorities` change priorities (`effect:"priority_changed"`).
  The AI acts on them on its own schedule. Re-issuing the same priorities every few seconds does
  nothing; give it 20–30 game seconds, then check `production` and `structures`.
- `build_now` / `train_now` ask for one specific thing now (`effect:"requested_now"`). Confirm it
  in `production` next turn — requested is not built.
- `attack` / `scout` order units immediately (`effect:"units_ordered"`).
- Regions: `my_base`, `enemy_start_1`, … are the start positions; use them before raw names.
```

- [ ] **Step 2: Docs** — replace the §13 bullets closed by this plan, add `-slowmofps` to §3 and the README runtime-flags table, add the new snapshot keys and the two tools to §5, change `PLAY-WITH-AN-LLM.md` step 1 to build Release and step 2's command to include `-e GX_BUILD_DIR=build/wasm-engine-release`, and document `-e 'EXTRA=-bridge -slowmofps 15'` as the "watchable" setting.

- [ ] **Step 3: Full verification** — `bash scripts/ci.sh` (ALL GREEN), all unit suites, every wire test old and new against Release, the E2E under `-control` and `-bridge`, and a flag-less 90 s boot showing zero `[BRIDGE]` lines. Then one live match with Claude Code, recorded in `RESULTS-llm-general.md`.

- [ ] **Step 4: Commit and push** — engine `wasm-build` to `fork` first, then `main`.

---

## Self-review notes

- Coverage against the live-match report: `under_attack` real (T4), threats (T5), combat log / loss deltas (T4, T10), "build this now" (T9), accepted-vs-happened (T9 `effect`), stale port (T1, root cause instead of `AUTO_PORT`), poll cadence (T11 prompt), diff snapshots (T4 deltas make manual diffing unnecessary). Against the earlier list: match result (T6), production (T7), semantic regions (T8), game-time wait (T10), slowness (T2 + Release in T11), observe-before-bind (T3). Not covered by design: `attack` committing every unit / `commit` ignored, and `scout` picking the first mobile unit — next plan, together with multi-agent, since group control is what specialists will need.
- Verify before building: `UpgradeTemplate`'s name accessor (T7); `Player::getPlayerTeams()` exact type (T9, mirror `hasProductionTeams`).
- Test runtime: T4–T6 are long (up to 12–20 min each). They are live-game gates like the existing wire tests, not CI.
