// SPDX-License-Identifier: GPL-3.0-or-later
// End-to-end wire test for the fighting skirmish-AI opponent (Task 4.3). The
// spec's v1 "done" is "watch an MCP agent play a complete macro game AGAINST THE
// BUILT-IN AI." The bare -file bring-up used to make slot 0 an idle human that
// never fights headless, so the bridge AI had no adversary. Task 4.3 flips slot 0
// to a SEPARATE skirmish AI so the match is AI-vs-AI. This test proves, via a
// single observe() on the real wasm game, that BOTH invariants hold:
//
//   (a) the BRIDGE player is unchanged — still a knob-having skirmish AI that
//       owns a base (self.faction == the bound side, non-empty structures); and
//   (b) there is a DISTINCT enemy player that is ALSO a skirmish AI (the new
//       fighting opponent), reported in observe().enemy.players[] with
//       is_ai:true and a different faction than the bridge player.
//
// Per concern C1 (headless logic slowdown) we do NOT wait for the opponent to
// actually build/attack — just that a second skirmish AI exists and is the enemy.
//
// Boot: EXTRA='-bridge -aidifficulty hard -slowmofps 30' — `-bridge` binds the
// bridge player to the China-side skirmish AI (deterministic even with two
// AIs); `-aidifficulty hard -slowmofps 30` gives both AIs a fighting (not
// brutal/huge-cash) setup at full logic speed so bases come up headless
// without the '-stress' Brutal-AI heap abort (OPEN-ITEMS §HEAP).
//
// Run: node tools/mcp-general/test/opponent.wire.test.mjs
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

const PORT = Number(process.env.PORT || 8147);
const MAP = process.env.MAP || 'Maps\\Alpine Assault.map';
const BOOT_MS = Number(process.env.WIRE_BOOT_MS || 240000);
const SEND_MS = Number(process.env.WIRE_SEND_MS || 90000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.env.PORT = String(PORT);
process.env.MAP = MAP;
process.env.EXTRA = bridgeExtra('-bridge -aidifficulty hard -slowmofps 30');
const { control } = await import(pathToFileURL(join(repo, 'scripts', 'serve-game.mjs')).href);

// ── Headless Chrome + CDP (mirrors bridge-player.wire.test.mjs) ──────────────
const cdpPort = 9833 + Math.floor((Date.now() % 500));
const prof = mkdtempSync(join(tmpdir(), 'wire-opp-'));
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

  // 2) Wait for the bridge-player binding line. Task 4.3 keeps this deterministic
  //    (binds to the designated bridge side) even though two skirmish AIs exist.
  const bindRe = /\[BRIDGE\] bound bridge player = (\d+) \(side '([^']*)', skirmishAI=(\d)\)/;
  let bind;
  const bindDeadline = Date.now() + SEND_MS;
  while (Date.now() < bindDeadline && !bind) {
    for (const l of consoleLines) { const m = bindRe.exec(l); if (m) { bind = m; break; } }
    if (!bind) await sleep(1000);
  }
  assert.ok(bind, `bridge player never bound within ${SEND_MS}ms. ` +
    `last console:\n${consoleLines.slice(-20).join('\n')}`);

  const bridgeIndex = Number(bind[1]);
  const bridgeSide = bind[2];
  const bridgeIsSkirmishAI = bind[3] === '1';
  console.log(`bridge bound: index=${bridgeIndex} side='${bridgeSide}' skirmishAI=${bridgeIsSkirmishAI}`);

  // (a) The bridge player is still the knob-having skirmish AI — NOT the opponent.
  assert.ok(bridgeIndex >= 0, `bridge index must be bound (>=0), got ${bridgeIndex}`);
  assert.equal(bridgeIsSkirmishAI, true,
    `bridge player must be a skirmish AI, not a passive slot. bind line: ${bind[0]}`);

  // 3) observe() on the bridge player. Proves (a) the bridge reads its own base,
  //    and (b) a distinct enemy skirmish AI exists.
  const obs = await sendRetry({ op: 'observe', args: {} }, SEND_MS);
  assert.ok(obs && typeof obs === 'object' && obs.self, `observe returned no self: ${JSON.stringify(obs)}`);

  // (a) observe reports the BRIDGE AI (faction matches the binding; owns a base).
  assert.equal(obs.self.faction, bridgeSide,
    `observe.self.faction must be the bound bridge AI's side '${bridgeSide}': ${JSON.stringify(obs.self)}`);
  const structCount = obs.structures ? Object.keys(obs.structures).length : 0;
  assert.ok(structCount > 0,
    `bridge AI should own a base (non-empty structures), got: ${JSON.stringify(obs.structures)}`);
  console.log('ok (a) — bridge player is a knob-having skirmish AI that owns a base');

  // (b) A DISTINCT enemy player that is ALSO a skirmish AI (the fighting opponent).
  const enemies = (obs.enemy && obs.enemy.players) || [];
  assert.ok(Array.isArray(enemies) && enemies.length >= 1,
    `expected at least one enemy player in observe, got: ${JSON.stringify(obs.enemy)}`);
  const aiOpponent = enemies.find((p) => p.is_ai === true);
  assert.ok(aiOpponent,
    `expected a fighting AI opponent (enemy with is_ai:true), got: ${JSON.stringify(enemies)}`);
  assert.notEqual(aiOpponent.player, bridgeIndex,
    `AI opponent must be a DISTINCT player from the bridge (${bridgeIndex}), got: ${JSON.stringify(aiOpponent)}`);
  assert.notEqual(aiOpponent.faction, bridgeSide,
    `AI opponent should be a different faction than the bridge AI ('${bridgeSide}'), got: ${JSON.stringify(aiOpponent)}`);
  console.log('ok (b) — a distinct fighting skirmish-AI opponent exists as the enemy');

  console.log(`match topology: bridge player = index ${bridgeIndex} (faction '${bridgeSide}', skirmish AI) ` +
    `vs opponent = index ${aiOpponent.player} (faction '${aiOpponent.faction}', skirmish AI). Both AI, free-for-all.`);
} catch (e) {
  failure = e;
} finally {
  try { cdpWs && cdpWs.close(); } catch { /* ignore */ }
  try { chrome.kill('SIGKILL'); } catch { /* ignore */ }
  await sleep(300);
}

if (failure) { console.error(failure.message || failure); process.exit(1); }
process.exit(0);
