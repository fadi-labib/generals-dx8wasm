// SPDX-License-Identifier: GPL-3.0-only
// End-to-end wire test for the first control-channel WRITE op (Task 3.1):
// `set_build_list` (spec A.2 set_build_priorities). Drives the real wasm game
// over the WebSocket and asserts the reordered build list echoes back.
//
// Round-trip under test (mirrors observe.wire.test.mjs):
//   Node control.send({op:'set_build_list', args:{order:[...]}})  --/control WS-->
//     browser gxControl inbox  --gxControl.poll()-->  wasm ControlBridge::tick()
//     --apply()--> mutates the bridge player's BuildList  --gxControl.deliver()-->
//     /control WS --> Node send() resolves with {accepted, applied_order}.
//
// The assertion is that apply() returns accepted:true and an applied_order that
// is a subsequence of the requested order (matched items, request order
// preserved) with length >= 1 — i.e. the mutation actually took, read back from
// the live post-mutation list, not merely parroting the request.
//
// Run: node tools/mcp-general/test/set-build-list.wire.test.mjs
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

const PORT = Number(process.env.PORT || 8138);
const MAP = process.env.MAP || 'Maps\\Alpine Assault.map';
const BOOT_MS = Number(process.env.WIRE_BOOT_MS || 240000);
const SEND_MS = Number(process.env.WIRE_SEND_MS || 90000);

// The requested build priority (faction-agnostic logical names, spec A.2 enum).
const ORDER = ['war_factory', 'power_plant', 'barracks', 'supply_center'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.env.PORT = String(PORT);
process.env.MAP = MAP;
// -control creates the engine's ControlBridge (off by default) without the rest of -bridge.
process.env.EXTRA = process.env.EXTRA || '-control';
const { control } = await import(pathToFileURL(join(repo, 'scripts', 'serve-game.mjs')).href);

// ── Headless Chrome + CDP (mirrors observe.wire.test.mjs) ───────────────────
const cdpPort = 9433 + Math.floor((Date.now() % 500));
const prof = mkdtempSync(join(tmpdir(), 'wire-bl-'));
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

// applied is a subsequence of req iff we can walk applied while advancing through req.
function isSubsequence(applied, req) {
  let i = 0;
  for (const a of applied) {
    while (i < req.length && req[i] !== a) i++;
    if (i >= req.length) return false;
    i++;
  }
  return true;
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

  // 2) Round-trip: retry set_build_list until the render-loop tick() answers it.
  const sendDeadline = Date.now() + SEND_MS;
  let result;
  let lastErr;
  while (Date.now() < sendDeadline && !result) {
    try {
      result = await control.send({ op: 'set_build_list', args: { order: ORDER } });
    } catch (e) {
      lastErr = e;
      await sleep(2000);
    }
  }
  assert.ok(result, `set_build_list never came back over the wire within ${SEND_MS}ms ` +
    `(last error: ${lastErr && lastErr.message}). last console:\n${consoleLines.slice(-15).join('\n')}`);

  // 3) Assert the mutation took.
  assert.ok(result && typeof result === 'object', 'reply result is not an object');
  assert.equal(result.accepted, true,
    `set_build_list not accepted: ${JSON.stringify(result)}`);
  assert.ok(Array.isArray(result.applied_order), 'missing applied_order[]');
  assert.ok(result.applied_order.length >= 1,
    `applied_order empty — nothing matched, so no mutation happened: ${JSON.stringify(result)}`);
  assert.ok(isSubsequence(result.applied_order, ORDER),
    `applied_order is not a subsequence of the request (order not preserved): ` +
    `${JSON.stringify(result.applied_order)} vs ${JSON.stringify(ORDER)}`);

  console.log('ok — set_build_list round-tripped over the /control WS and reordered the build list');
  console.log(JSON.stringify(result));

  // 4) Coverage, not silence: an order full of items that match nothing in the
  //    build list must NOT be reported as a silent success. Retry the same way
  //    as step 2 (the render-loop tick() answers on its own cadence).
  const noMatchDeadline = Date.now() + SEND_MS;
  let noMatchResult;
  let noMatchErr;
  while (Date.now() < noMatchDeadline && !noMatchResult) {
    try {
      noMatchResult = await control.send({ op: 'set_build_list', args: { order: ['nonexistent_thing_xyz'] } });
    } catch (e) {
      noMatchErr = e;
      await sleep(2000);
    }
  }
  assert.ok(noMatchResult, `set_build_list (no-match) never came back over the wire within ${SEND_MS}ms ` +
    `(last error: ${noMatchErr && noMatchErr.message}). last console:\n${consoleLines.slice(-15).join('\n')}`);
  assert.ok(noMatchResult && typeof noMatchResult === 'object', 'no-match reply result is not an object');
  assert.equal(noMatchResult.accepted, false,
    `set_build_list with an all-unmatched order must be accepted:false, got: ${JSON.stringify(noMatchResult)}`);
  assert.ok(typeof noMatchResult.reason === 'string' && noMatchResult.reason.length > 0,
    `accepted:false reply is missing a reason: ${JSON.stringify(noMatchResult)}`);

  console.log('ok — set_build_list with an all-unmatched order returned accepted:false with a reason');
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
