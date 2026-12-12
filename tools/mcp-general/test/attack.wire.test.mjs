// SPDX-License-Identifier: GPL-3.0-or-later
// End-to-end wire test for the hardest control-channel WRITE op (Task 3.3):
// `attack` (spec A.4). Drives the real wasm game over the WebSocket and asserts
// that an attack-move order is ISSUED to the commanding player's combat units,
// and that attacking a region the commander cannot see is NOT rejected for fog
// but comes back accepted:true with a `warning`.
//
// Round-trip under test (mirrors set-team-priorities.wire.test.mjs):
//   Node control.send({op:'attack', args:{target_region:'<name>'}})  --/control WS-->
//     browser gxControl inbox  --gxControl.poll()-->  wasm ControlBridge::tick()
//     --apply()--> gathers the commanding player's weapon-bearing combat units
//     and issues aiAttackMoveToPosition(region.center) to each; annotates (never
//     gates) with the region's shroud status via ThePartitionManager
//     --gxControl.deliver()--> /control WS --> Node send() resolves with
//     {accepted, teams_committed, target, warning?}.
//
// Assertions:
//   - a fogged target -> accepted:true, teams_committed is a number (>=0),
//     target echoes the region, and a non-empty `warning` is present (fog warns,
//     never blocks — the whole point of A.4).
//   - an unknown region -> accepted:false with a reason (coverage, not silence).
//
// Combat units: the -file skirmish makes slot 1 a skirmish AI that BUILDS an
// army (slot 0, the human/bridge player, only ever owns its command center +
// dozer — no combat units). We boot with EXTRA='-aidifficulty hard -slowmofps 30'
// (a fighting AI at full logic speed, no huge cash) so an army — and thus
// attack-role units for apply()'s player-selection fallback to find — comes up
// within the test window without the '-stress' Brutal-AI heap abort (OPEN-ITEMS
// §HEAP: '-stress' aborts the engine around logic frame 315).
//
// Run: node tools/mcp-general/test/attack.wire.test.mjs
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

const PORT = Number(process.env.PORT || 8148);
const MAP = process.env.MAP || 'Maps\\Alpine Assault.map';
const BOOT_MS = Number(process.env.WIRE_BOOT_MS || 240000);
const SEND_MS = Number(process.env.WIRE_SEND_MS || 90000);
// The commanding player's army is built up by the AI over time; give it a
// generous window to produce weapon-bearing combat units for apply() to commit.
// A hard (not brutal/huge-cash) AI is slower to field an army than '-stress'
// was, hence the larger budget than the old '-stress' default.
const ATTACK_MS = Number(process.env.WIRE_ATTACK_MS || 360000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.env.PORT = String(PORT);
process.env.MAP = MAP;
// Hard AI at full logic speed, no huge cash (see file header for why, not '-stress').
process.env.EXTRA = bridgeExtra('-aidifficulty hard -slowmofps 30');   // adds -control: the engine bridge is opt-in
const { control } = await import(pathToFileURL(join(repo, 'scripts', 'serve-game.mjs')).href);

// ── Headless Chrome + CDP (mirrors set-team-priorities.wire.test.mjs) ────────
const cdpPort = 9633 + Math.floor((Date.now() % 500));
const prof = mkdtempSync(join(tmpdir(), 'wire-atk-'));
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

// Retry a single control op until the render-loop tick() answers it (early sends
// can reject / time out before the bridge is polling). Returns the parsed reply.
async function sendRetry(payload, budgetMs) {
  const deadline = Date.now() + budgetMs;
  let reply; let lastErr;
  while (Date.now() < deadline && !reply) {
    try { reply = await control.send(payload); }
    catch (e) { lastErr = e; await sleep(2000); }
  }
  if (!reply) throw new Error(`op never came back within ${budgetMs}ms (last error: ${lastErr && lastErr.message})`);
  return reply;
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

  // 2) Get a real region list from a live observation.
  const obs = await sendRetry({ op: 'observe', args: {} }, SEND_MS);
  assert.ok(obs && obs.map && Array.isArray(obs.map.regions) && obs.map.regions.length > 0,
    `observe returned no map.regions to target: ${JSON.stringify(obs && obs.map)}`);
  const regions = obs.map.regions;

  // 3) Attack a region the commander cannot see. The commanding player (the AI
  //    that owns the army) reveals only a small area around its base, so most
  //    regions are fogged for it. Sweep regions until one comes back accepted:true
  //    WITH a warning (fogged target). We retry across ATTACK_MS because the army
  //    is produced over time — until it exists, apply() correctly returns the
  //    resource-only rejection "no attack-role teams available".
  let happy;
  let lastReply;
  const attackDeadline = Date.now() + ATTACK_MS;
  while (Date.now() < attackDeadline && !happy) {
    for (const region of regions) {
      let r;
      try { r = await control.send({ op: 'attack', args: { target_region: region } }); }
      catch { continue; }
      lastReply = r;
      if (r && r.accepted === true && r.warning) { happy = r; break; }
      // No army yet -> wait and re-sweep (don't hammer every region uselessly).
      if (r && r.accepted === false && /no attack-role/i.test(r.reason || '')) break;
      // accepted:true but this region is currently visible (no warning): keep
      // scanning for a fogged one.
    }
    if (!happy) await sleep(3000);
  }

  assert.ok(happy, `no fogged region ever came back accepted:true with a warning within ${ATTACK_MS}ms ` +
    `(last reply: ${JSON.stringify(lastReply)}). last console:\n${consoleLines.slice(-15).join('\n')}`);

  // 4) Assert the fog-warns-not-blocks contract.
  assert.equal(happy.accepted, true, `attack into fog must be accepted: ${JSON.stringify(happy)}`);
  assert.equal(typeof happy.teams_committed, 'number', `teams_committed must be a number: ${JSON.stringify(happy)}`);
  assert.ok(happy.teams_committed >= 0, `teams_committed must be >= 0: ${JSON.stringify(happy)}`);
  assert.ok(typeof happy.target === 'string' && happy.target.length > 0, `missing target echo: ${JSON.stringify(happy)}`);
  assert.ok(typeof happy.warning === 'string' && happy.warning.length > 0,
    `fogged target must carry a non-empty warning (fog warns, never blocks): ${JSON.stringify(happy)}`);

  console.log('ok — attack into a fogged region round-tripped accepted:true WITH a warning (fog warns, never blocks)');
  console.log(JSON.stringify(happy));

  // 5) Coverage, not silence: an unknown region must be rejected accepted:false
  //    with a reason (this rejection precedes the unit check, so it holds
  //    regardless of army state).
  const bad = await sendRetry({ op: 'attack', args: { target_region: '__no_such_region_xyz__' } }, SEND_MS);
  assert.ok(bad && typeof bad === 'object', 'unknown-region reply is not an object');
  assert.equal(bad.accepted, false, `unknown region must be accepted:false, got: ${JSON.stringify(bad)}`);
  assert.ok(typeof bad.reason === 'string' && bad.reason.length > 0,
    `accepted:false reply is missing a reason: ${JSON.stringify(bad)}`);

  console.log('ok — attack on an unknown region returned accepted:false with a reason');
  console.log(JSON.stringify(bad));
} catch (e) {
  failure = e;
} finally {
  try { cdpWs && cdpWs.close(); } catch { /* ignore */ }
  try { chrome.kill('SIGKILL'); } catch { /* ignore */ }
  await sleep(300);
}

if (failure) { console.error(failure.message || failure); process.exit(1); }
process.exit(0);
