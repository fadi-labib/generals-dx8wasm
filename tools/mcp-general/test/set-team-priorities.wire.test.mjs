// SPDX-License-Identifier: GPL-3.0-or-later
// End-to-end wire test for the second control-channel WRITE op (Task 3.2):
// `set_team_priorities` (spec A.3). Drives the real wasm game over the
// WebSocket and asserts the mutated TeamPrototype priorities echo back.
//
// Round-trip under test (mirrors set-build-list.wire.test.mjs):
//   Node control.send({op:'set_team_priorities', args:{teams:[...]}})  --/control WS-->
//     browser gxControl inbox  --gxControl.poll()-->  wasm ControlBridge::tick()
//     --apply()--> mutates TeamPrototype::getTemplateInfo()->m_productionPriority
//     --gxControl.deliver()--> /control WS --> Node send() resolves with
//     {accepted, active_teams}.
//
// The assertion is that apply() returns accepted:true and active_teams
// contains at least one entry whose priority matches the requested value --
// i.e. the mutation actually took, read back from the live post-mutation
// TeamPrototype, not merely parroting the request.
//
// Run: node tools/mcp-general/test/set-team-priorities.wire.test.mjs
// (Requires system google-chrome + a built build/wasm-engine/GeneralsMD.)
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { bridgeExtra } from './lib/bridge-extra.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const buildJs = join(repo, 'build', 'wasm-engine', 'GeneralsMD', 'GeneralsXZH.js');
assert.ok(existsSync(buildJs), `build not found (${buildJs}) — run scripts/build-engine.sh z_generals`);

const PORT = Number(process.env.PORT || 8139);
const MAP = process.env.MAP || 'Maps\\Alpine Assault.map';
const BOOT_MS = Number(process.env.WIRE_BOOT_MS || 240000);
const SEND_MS = Number(process.env.WIRE_SEND_MS || 90000);

// A unit type real skirmish AI teams on Alpine Assault are actually built
// around. The bridge player (the human/America side) owns only its own
// trivial default team (no unit composition) -- exactly like set_build_list
// falling back off a human's empty build list -- so set_team_priorities'
// player selection (ControlBridge.cpp::hasProductionTeams) falls through to
// the AI side, China. Verified live via a throwaway debug_dump_teams probe
// (op removed before commit): China's skirmish teams are e.g.
// "China Big Base Expanders1" -> [ChinaTankBattleMaster, ...]. The LOGICAL
// name is used on purpose: kUnitLogicalMap maps crusader_tank to BattleMaster
// for China, and this is the only test that proves a schema-valid MCP call
// (the enum allows no raw template names) reaches a real China team. It used
// to pass "BattleMaster" directly, which hid that the table was USA-only.
const UNIT = process.env.UNIT || 'crusader_tank';
const PRIORITY = 9;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.env.PORT = String(PORT);
process.env.MAP = MAP;
process.env.EXTRA = bridgeExtra();   // the engine bridge is opt-in
const { control } = await import(pathToFileURL(join(repo, 'scripts', 'serve-game.mjs')).href);

// ── Headless Chrome + CDP (mirrors set-build-list.wire.test.mjs) ────────────
const cdpPort = 9533 + Math.floor((Date.now() % 500));
const prof = mkdtempSync(join(tmpdir(), 'wire-tp-'));
const gpuFlags = process.env.WIRE_SWIFTSHADER
  ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  : ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu'];

const chrome = spawn('google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
  ...gpuFlags,
  '--autoplay-policy=no-user-gesture-required',
  '--window-size=1280,800', `--remote-debugging-port=${cdpPort}`,
  `--user-data-dir=${prof}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore'] });

const consoleLines = [];
let cdpWs;
let failure;

async function cdpConnect() {
  let target;
  for (let i = 0; i < 40 && !target; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
      target = (await r.json()).webSocketDebuggerUrl;
    } catch { /* retry */ }
    if (!target) await sleep(250);
  }
  if (!target) throw new Error('chrome debug endpoint never came up');

  const ws = new WebSocket(target);
  cdpWs = ws;
  let id = 0; const pending = new Map();
  const send = (method, params = {}, sessionId) => new Promise((res) => {
    const mid = ++id; pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params, sessionId }));
  });
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
    if (m.method === 'Runtime.consoleAPICalled') {
      const txt = (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      consoleLines.push(txt);
    }
  };
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` }, sessionId);
}

try {
  await cdpConnect();

  // 1) Wait for the match to load.
  const bootDeadline = Date.now() + BOOT_MS;
  let matchUp = false;
  while (Date.now() < bootDeadline && !matchUp) {
    if (consoleLines.some((l) => /\[BRIDGE\]\s+\d+\s+regions derived/.test(l))) matchUp = true;
    else await sleep(1000);
  }
  assert.ok(matchUp, `match never loaded within ${BOOT_MS}ms (no "[BRIDGE] ... regions derived" line). ` +
    `last console:\n${consoleLines.slice(-15).join('\n')}`);

  // 2) Round-trip: retry set_team_priorities until the render-loop tick() answers it.
  const sendDeadline = Date.now() + SEND_MS;
  let result;
  let lastErr;
  while (Date.now() < sendDeadline && !result) {
    try {
      result = await control.send({
        op: 'set_team_priorities',
        args: { teams: [{ unit: UNIT, priority: PRIORITY }] },
      });
    } catch (e) {
      lastErr = e;
      await sleep(2000);
    }
  }
  assert.ok(result, `set_team_priorities never came back over the wire within ${SEND_MS}ms ` +
    `(last error: ${lastErr && lastErr.message}). last console:\n${consoleLines.slice(-15).join('\n')}`);

  // 3) Assert the mutation took.
  assert.ok(result && typeof result === 'object', 'reply result is not an object');
  assert.equal(result.accepted, true,
    `set_team_priorities not accepted: ${JSON.stringify(result)}`);
  assert.ok(Array.isArray(result.active_teams), 'missing active_teams[]');
  assert.ok(result.active_teams.length >= 1,
    `active_teams empty — nothing matched, so no mutation happened: ${JSON.stringify(result)}`);
  assert.ok(result.active_teams.some((t) => t && t.priority === PRIORITY),
    `no active_teams entry reflects the requested priority ${PRIORITY}: ${JSON.stringify(result)}`);

  console.log('ok — set_team_priorities round-tripped over the /control WS and raised a team priority');
  console.log(JSON.stringify(result));

  // 4) Coverage, not silence: a unit that matches nothing must NOT be reported
  //    as a silent success. Retry the same way as step 2.
  const noMatchDeadline = Date.now() + SEND_MS;
  let noMatchResult;
  let noMatchErr;
  while (Date.now() < noMatchDeadline && !noMatchResult) {
    try {
      noMatchResult = await control.send({
        op: 'set_team_priorities',
        args: { teams: [{ unit: 'nonexistent_xyz', priority: 9 }] },
      });
    } catch (e) {
      noMatchErr = e;
      await sleep(2000);
    }
  }
  assert.ok(noMatchResult, `set_team_priorities (no-match) never came back over the wire within ${SEND_MS}ms ` +
    `(last error: ${noMatchErr && noMatchErr.message}). last console:\n${consoleLines.slice(-15).join('\n')}`);
  assert.ok(noMatchResult && typeof noMatchResult === 'object', 'no-match reply result is not an object');
  assert.equal(noMatchResult.accepted, false,
    `set_team_priorities with an unmatched unit must be accepted:false, got: ${JSON.stringify(noMatchResult)}`);
  assert.ok(typeof noMatchResult.reason === 'string' && noMatchResult.reason.length > 0,
    `accepted:false reply is missing a reason: ${JSON.stringify(noMatchResult)}`);

  console.log('ok — set_team_priorities with an unmatched unit returned accepted:false with a reason');
  console.log(JSON.stringify(noMatchResult));
} catch (e) {
  failure = e;
} finally {
  try { cdpWs && cdpWs.close(); } catch { /* ignore */ }
  try { chrome.kill('SIGKILL'); } catch { /* ignore */ }
  await sleep(300);
}

if (failure) { console.error(failure.message || failure); process.exit(1); }
process.exit(0);
