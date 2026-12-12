// SPDX-License-Identifier: GPL-3.0-or-later
// End-to-end wire test for the bridge-player binding (Task 4.2). Drives the real
// wasm game booted with the `-bridge` opt-in and asserts that observe() and the
// write-ops are AUTHORITATIVE on the bound bridge player — the knob-having
// skirmish AI (the player owning a build list + production teams), NOT the empty
// human slot.
//
// Why this matters (concern C4): fog is per-player. If observe() read one player
// and the write-ops acted on another, a scout/attack would move a foreign
// player's units and reveal nothing in the bridge player's observe(). Task 4.2
// binds m_bridgePlayerIndex once at match start and makes every op act on THAT
// player. This test proves the binding + authority end-to-end:
//   1) the engine logs "[BRIDGE] bound bridge player = N (side 'X', skirmishAI=1)"
//      — assert it bound to a *skirmish AI*, not the human;
//   2) observe() reports that AI's faction/economy (self.faction === X, and the
//      AI owns a base) — proving observe reads the bridge player, not slot 0;
//   3) set_build_list returns a non-empty applied_order — proving the write-op
//      acted on the bridge player, which (unlike the human) owns a build list.
//
// Boot: EXTRA='-bridge -aidifficulty hard -slowmofps 30' — `-bridge` binds the
// bridge player (and enables slow-mo); `-aidifficulty hard -slowmofps 30` gives
// the AI a fighting (not brutal/huge-cash) setup at full logic speed so its
// base/build list come up headless without the '-stress' Brutal-AI heap abort
// (OPEN-ITEMS §HEAP). A plain launch (no -bridge) is unchanged (bridge index
// stays -1).
//
// Run: node tools/mcp-general/test/bridge-player.wire.test.mjs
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

const PORT = Number(process.env.PORT || 8150);
const MAP = process.env.MAP || 'Maps\\Alpine Assault.map';
const BOOT_MS = Number(process.env.WIRE_BOOT_MS || 240000);
const SEND_MS = Number(process.env.WIRE_SEND_MS || 90000);

// Faction-agnostic logical build order (spec A.2 enum). The bridge AI owns a
// build list, so at least one of these must match -> non-empty applied_order.
const ORDER = ['war_factory', 'power_plant', 'barracks', 'supply_center'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.env.PORT = String(PORT);
process.env.MAP = MAP;
// -bridge: bind the bridge player to the knob-having skirmish AI (+ slow-mo).
// -aidifficulty hard -slowmofps 30: a fighting (not brutal/huge-cash) AI at
// full logic speed, so its base/build list come up headless (see file header).
process.env.EXTRA = bridgeExtra('-bridge -aidifficulty hard -slowmofps 30');
const { control } = await import(pathToFileURL(join(repo, 'scripts', 'serve-game.mjs')).href);

// ── Headless Chrome + CDP (mirrors scout.wire.test.mjs) ──────────────────────
const cdpPort = 9733 + Math.floor((Date.now() % 500));
const prof = mkdtempSync(join(tmpdir(), 'wire-brg-'));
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

  // 2) Wait for the bridge-player binding line and parse it. The binding is lazy
  //    (tick() waits until a player owns BOTH a build list AND production teams),
  //    so give it a window after the match comes up.
  const bindRe = /\[BRIDGE\] bound bridge player = (\d+) \(side '([^']*)', skirmishAI=(\d)\)/;
  let bind;
  const bindDeadline = Date.now() + SEND_MS;
  while (Date.now() < bindDeadline && !bind) {
    for (const l of consoleLines) { const m = bindRe.exec(l); if (m) { bind = m; break; } }
    if (!bind) await sleep(1000);
  }
  assert.ok(bind, `bridge player never bound within ${SEND_MS}ms (no "[BRIDGE] bound bridge player" line). ` +
    `last console:\n${consoleLines.slice(-20).join('\n')}`);

  const bridgeIndex = Number(bind[1]);
  const bridgeSide = bind[2];
  const bridgeIsSkirmishAI = bind[3] === '1';
  console.log(`bridge bound: index=${bridgeIndex} side='${bridgeSide}' skirmishAI=${bridgeIsSkirmishAI}`);

  // The whole point of Task 4.2's plan-correction: the bridge player MUST be the
  // knob-having skirmish AI, NOT the empty human slot.
  assert.ok(bridgeIndex >= 0, `bridge index must be bound (>=0), got ${bridgeIndex}`);
  assert.equal(bridgeIsSkirmishAI, true,
    `bridge player must be a skirmish AI (the knob-having player), not the human slot. bind line: ${bind[0]}`);
  assert.ok(bridgeSide.length > 0, `bridge side should be a real faction, got '${bridgeSide}'`);

  // 3) observe() must report the BRIDGE player (that AI), not slot 0. Prove it by
  //    matching self.faction to the bound AI's side, and by the AI owning a base.
  const obs = await sendRetry({ op: 'observe', args: {} }, SEND_MS);
  assert.ok(obs && typeof obs === 'object' && obs.self, `observe returned no self: ${JSON.stringify(obs)}`);
  assert.equal(obs.self.faction, bridgeSide,
    `observe.self.faction must be the bound bridge AI's side '${bridgeSide}' (not the human slot's): ` +
    `${JSON.stringify(obs.self)}`);
  const structCount = obs.structures ? Object.keys(obs.structures).length : 0;
  assert.ok(structCount > 0,
    `bridge AI should own a base (non-empty structures), got: ${JSON.stringify(obs.structures)}`);

  console.log('ok — observe() reports the bound bridge AI player (faction + base match the binding)');
  console.log(JSON.stringify({ self: obs.self, structures: obs.structures }));

  // 4) A write-op must act on the bridge player. set_build_list only succeeds if
  //    the target player owns a build list — which the human slot does NOT and
  //    the bridge AI DOES. A non-empty applied_order therefore proves the op was
  //    authoritative on the bridge (AI) player (fixes C4).
  const sendDeadline = Date.now() + SEND_MS;
  let result; let lastErr;
  while (Date.now() < sendDeadline && !result) {
    try { result = await control.send({ op: 'set_build_list', args: { order: ORDER } }); }
    catch (e) { lastErr = e; await sleep(2000); }
  }
  assert.ok(result, `set_build_list never came back within ${SEND_MS}ms ` +
    `(last error: ${lastErr && lastErr.message}). last console:\n${consoleLines.slice(-15).join('\n')}`);
  assert.equal(result.accepted, true, `set_build_list not accepted: ${JSON.stringify(result)}`);
  assert.ok(Array.isArray(result.applied_order) && result.applied_order.length >= 1,
    `applied_order empty — the op did not act on a build-list-owning player (the bridge AI): ` +
    `${JSON.stringify(result)}`);

  console.log('ok — set_build_list acted on the bridge AI player (non-empty applied_order)');
  console.log(JSON.stringify(result));

  console.log(`match topology: bridge player = index ${bridgeIndex} (faction '${bridgeSide}', skirmish AI); ` +
    `enemy players in observe = ${JSON.stringify((obs.enemy && obs.enemy.players || []).map((p) => ({ player: p.player, faction: p.faction })))}`);
} catch (e) {
  failure = e;
} finally {
  try { cdpWs && cdpWs.close(); } catch { /* ignore */ }
  try { chrome.kill('SIGKILL'); } catch { /* ignore */ }
  await sleep(300);
}

if (failure) { console.error(failure.message || failure); process.exit(1); }
process.exit(0);
