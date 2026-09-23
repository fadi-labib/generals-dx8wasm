// SPDX-License-Identifier: GPL-3.0-only
// End-to-end wire test for the LLM control channel (Task 2.3): drive the real
// wasm game over the WebSocket and get an `observe` reply back.
//
// Round-trip under test:
//   Node control.send({op:'observe'})  --/control WS-->  browser gxControl inbox
//     --gxControl.poll()-->  wasm ControlBridge::tick()  --observe()-->
//     gxControl.deliver()  --/control WS-->  Node send() resolves with result.
//
// We import scripts/serve-game.mjs so the HTTP server + exported `control`
// channel run IN-PROCESS (PORT+MAP set first; serve-game listens on import and
// boots straight into a skirmish). Then we launch headless Chrome at the game
// URL so web-mp/control.js connects to /control, wait for the match to load
// (the engine's "[BRIDGE] N regions derived" console line, which passes
// serve-game's printErr filter), and finally call control.send({op:'observe'})
// and assert a spec-§4 observation comes back over the wire.
//
// Run: node tools/mcp-general/test/observe.wire.test.mjs
// (Requires system google-chrome + a built build/wasm-engine/GeneralsMD.)
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const buildJs = join(repo, 'build', 'wasm-engine', 'GeneralsMD', 'GeneralsXZH.js');
assert.ok(existsSync(buildJs), `build not found (${buildJs}) — run scripts/build-engine.sh z_generals`);

const PORT = Number(process.env.PORT || 8137);
const MAP = process.env.MAP || 'Maps\\Alpine Assault.map';
// The wasm boots the menu then loads the skirmish map; on the real GPU this is
// ~60s. Wait for the "[BRIDGE]" match-init console line, then give the round
// trip its own budget (tick() polls at render framerate once in-game).
const BOOT_MS = Number(process.env.WIRE_BOOT_MS || 240000);
const SEND_MS = Number(process.env.WIRE_SEND_MS || 90000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.env.PORT = String(PORT);
process.env.MAP = MAP;
// -control creates the engine's ControlBridge (off by default) without the rest of -bridge.
process.env.EXTRA = process.env.EXTRA || '-control';
// Import serve-game.mjs: this starts the in-process HTTP server, the /control
// WS endpoint, and hands us the Node-side control channel.
const { control } = await import(pathToFileURL(join(repo, 'scripts', 'serve-game.mjs')).href);

// ── Headless Chrome + CDP (mirrors scripts/cap-shot.mjs) ────────────────────
const cdpPort = 9333 + Math.floor((Date.now() % 500));
const prof = mkdtempSync(join(tmpdir(), 'wire-'));
// Real GPU (ANGLE-GL) renders far faster than SwiftShader, so the render-loop
// tick() polls the control WS sooner. Override with WIRE_SWIFTSHADER=1.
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

function assertObservation(r) {
  assert.ok(r && typeof r === 'object', 'reply result is not an object');
  assert.equal(typeof r.frame, 'number', 'missing frame');
  assert.ok(r.self && typeof r.self === 'object', 'missing self');
  assert.equal(typeof r.self.cash, 'number', 'missing self.cash');
  assert.ok(r.self.power && typeof r.self.power === 'object', 'missing self.power');
  assert.ok('faction' in r.self, 'missing self.faction');
  assert.ok(r.structures && typeof r.structures === 'object', 'missing structures');
  assert.ok(r.army && typeof r.army === 'object', 'missing army');
  assert.equal(typeof r.army.total, 'number', 'missing army.total');
  assert.ok(r.army.by_type && typeof r.army.by_type === 'object', 'missing army.by_type');
  assert.ok(r.map && Array.isArray(r.map.regions), 'missing map.regions[]');
  assert.ok(r.map.regions.length > 0, 'map.regions empty (region derivation broken)');
  assert.ok(r.enemy && Array.isArray(r.enemy.players), 'missing enemy.players[]');
  // The bridge player owns a base at match start.
  assert.ok(Object.keys(r.structures).length > 0,
    'observed player has no structures — bridge player selection likely picked the wrong slot');
}

try {
  await cdpConnect();

  // 1) Wait for the match to load (engine prints "[BRIDGE] N regions derived"
  //    from ControlBridge::init() when the skirmish starts).
  const bootDeadline = Date.now() + BOOT_MS;
  let matchUp = false;
  while (Date.now() < bootDeadline && !matchUp) {
    if (consoleLines.some((l) => /\[BRIDGE\]\s+\d+\s+regions derived/.test(l))) matchUp = true;
    else await sleep(1000);
  }
  assert.ok(matchUp, `match never loaded within ${BOOT_MS}ms (no "[BRIDGE] ... regions derived" line). ` +
    `last console:\n${consoleLines.slice(-15).join('\n')}`);

  // 2) Round-trip: retry observe until the render-loop tick() answers it. Early
  //    sends can reject ("no browser connected") or time out (bridge player not
  //    yet set / tick() not polling until fully in-game); retry until GREEN.
  const sendDeadline = Date.now() + SEND_MS;
  let result;
  let lastErr;
  while (Date.now() < sendDeadline && !result) {
    try {
      result = await control.send({ op: 'observe', args: {} });
    } catch (e) {
      lastErr = e;
      await sleep(2000);
    }
  }
  assert.ok(result, `observe never came back over the wire within ${SEND_MS}ms ` +
    `(last error: ${lastErr && lastErr.message}). last console:\n${consoleLines.slice(-15).join('\n')}`);

  assertObservation(result);

  console.log('ok — observe round-tripped over the /control WS and returned a valid §4 observation');
  console.log(JSON.stringify(result));
} catch (e) {
  failure = e;
} finally {
  try { cdpWs && cdpWs.close(); } catch { /* ignore */ }
  try { chrome.kill('SIGKILL'); } catch { /* ignore */ }
  await sleep(300);
}

if (failure) { console.error(failure.message || failure); process.exit(1); }
process.exit(0);
