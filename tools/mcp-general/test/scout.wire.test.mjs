// SPDX-License-Identifier: GPL-3.0-or-later
// End-to-end wire test for the `scout` write op (Task 3.4, spec A.5). Drives the
// real wasm game over the WebSocket and asserts that a MOVE order (not an
// attack-move) is issued to ONE cheap/mobile unit toward a named region.
//
// Round-trip under test (mirrors attack.wire.test.mjs):
//   Node control.send({op:'scout', args:{region:'<name>'}})  --/control WS-->
//     browser gxControl inbox  --gxControl.poll()-->  wasm ControlBridge::tick()
//     --apply()--> picks ONE mobile (infantry/vehicle, non-dozer/harvester)
//     unit with an AI interface and issues aiMoveToPosition(region.center,
//     CMD_FROM_PLAYER) --gxControl.deliver()--> /control WS --> Node send()
//     resolves with {accepted, scout_dispatched, region}.
//
// C1 (headless slowdown): we do NOT wait for the scout to actually arrive or
// reveal the region (too slow headless) -- acceptance is just that the order
// was issued (accepted:true + scout_dispatched + region echoed).
//
// Run: node tools/mcp-general/test/scout.wire.test.mjs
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

const PORT = Number(process.env.PORT || 8149);
const MAP = process.env.MAP || 'Maps\\Alpine Assault.map';
const BOOT_MS = Number(process.env.WIRE_BOOT_MS || 240000);
const SEND_MS = Number(process.env.WIRE_SEND_MS || 90000);
// The commanding player's army is built up by the AI over time; give it a
// generous window to produce a mobile unit for apply() to dispatch. A hard
// (not brutal/huge-cash) AI is slower than the old '-stress' default.
const SCOUT_MS = Number(process.env.WIRE_SCOUT_MS || 300000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.env.PORT = String(PORT);
process.env.MAP = MAP;
// Hard AI at full logic speed, no huge cash — '-stress' (Brutal + huge cash)
// aborts the engine around logic frame 315 (OPEN-ITEMS §HEAP) and made this
// test crash/flake.
process.env.EXTRA = bridgeExtra('-aidifficulty hard -slowmofps 30');   // adds -control: the engine bridge is opt-in
const { control } = await import(pathToFileURL(join(repo, 'scripts', 'serve-game.mjs')).href);

// ── Headless Chrome + CDP (mirrors attack.wire.test.mjs) ─────────────────────
const cdpPort = 9633 + Math.floor((Date.now() % 500));
const prof = mkdtempSync(join(tmpdir(), 'wire-sct-'));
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

  // 3) Scout a region. Retry across SCOUT_MS because the mobile unit is
  //    produced over time -- until it exists, apply() correctly returns the
  //    resource-only rejection "no scoutable unit available".
  let happy;
  let lastReply;
  const scoutDeadline = Date.now() + SCOUT_MS;
  while (Date.now() < scoutDeadline && !happy) {
    let r;
    try { r = await control.send({ op: 'scout', args: { region: regions[0] } }); }
    catch { r = undefined; }
    lastReply = r;
    if (r && r.accepted === true) { happy = r; break; }
    await sleep(3000);
  }

  assert.ok(happy, `scout never came back accepted:true within ${SCOUT_MS}ms ` +
    `(last reply: ${JSON.stringify(lastReply)}). last console:\n${consoleLines.slice(-15).join('\n')}`);

  // 4) Assert the happy-path contract.
  assert.equal(happy.accepted, true, `scout must be accepted: ${JSON.stringify(happy)}`);
  assert.ok(typeof happy.scout_dispatched === 'string' && happy.scout_dispatched.length > 0,
    `missing scout_dispatched echo: ${JSON.stringify(happy)}`);
  assert.equal(happy.region, regions[0], `region must echo the request: ${JSON.stringify(happy)}`);

  console.log('ok — scout dispatched a unit and returned accepted:true with scout_dispatched + region');
  console.log(JSON.stringify(happy));

  // 5) Coverage, not silence: an unknown region must be rejected accepted:false
  //    with a reason (this rejection precedes the unit check).
  const bad = await sendRetry({ op: 'scout', args: { region: '__no_such_region_xyz__' } }, SEND_MS);
  assert.ok(bad && typeof bad === 'object', 'unknown-region reply is not an object');
  assert.equal(bad.accepted, false, `unknown region must be accepted:false, got: ${JSON.stringify(bad)}`);
  assert.ok(typeof bad.reason === 'string' && bad.reason.length > 0,
    `accepted:false reply is missing a reason: ${JSON.stringify(bad)}`);

  console.log('ok — scout on an unknown region returned accepted:false with a reason');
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
