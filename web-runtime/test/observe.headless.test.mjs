// SPDX-License-Identifier: GPL-3.0-only
// Headless verification of ControlBridge::observe() (Task 1.2).
//
// Boots the wasm GeneralsX build straight into a skirmish (serve-game.mjs with a
// MAP env), captures the browser console via cap-shot.mjs (CDP), and asserts the
// engine's temporary "[BRIDGE][OBS] {json}" line (emitted once at an early frame
// by ControlBridge::tick()) parses as JSON and carries the spec-§4 keys.
//
// The core correctness check is FOG GATING: at the sampled early frame the local
// player has not scouted, so every enemy player's fog-limited "structures_seen" /
// "army_seen" tallies must count ONLY currently-visible objects — an unscouted
// enemy base must be absent. We assert the enemy section respects fog by requiring
// that its reported visible-object count equals the number of objects actually
// listed (no fogged objects leaked in) and, for an unscouted start, is empty.
//
// Run: node web-runtime/test/observe.headless.test.mjs
// (Requires system google-chrome + a built build/wasm-engine/GeneralsMD.)
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const buildJs = join(repo, 'build', 'wasm-engine', 'GeneralsMD', 'GeneralsXZH.js');
assert.ok(existsSync(buildJs), `build not found (${buildJs}) — run scripts/build-engine.sh z_generals`);

const PORT = Number(process.env.PORT || 8123);
const MAP = process.env.MAP || 'Maps\\Alpine Assault.map';
// The wasm logic clock is slow headless (~2 logic frames/sec); observe() emits at
// frame >= 90, so allow a generous capture window on top of menu+map load time.
const WAIT_MS = Number(process.env.OBS_WAIT_MS || 200000);
const out = join(mkdtempSync(join(tmpdir(), 'obs-')), 'obs.png');
const logPath = out.replace(/\.png$/, '') + '.log';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1) Boot the game server straight into the skirmish.
const srv = spawn('node', [join(repo, 'scripts', 'serve-game.mjs')], {
  cwd: repo,
  env: { ...process.env, PORT: String(PORT), MAP, EXTRA: process.env.EXTRA || '-control' },   // -control: the bridge is opt-in
  stdio: ['ignore', 'inherit', 'inherit'],
});

let failure;
try {
  // Wait for the HTTP server to accept connections.
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/`); up = r.ok; } catch { /* retry */ }
    if (!up) await sleep(500);
  }
  assert.ok(up, `serve-game.mjs never came up on :${PORT}`);

  // 2) Capture the game on the real GPU; cap-shot writes a .log of console lines.
  execFileSync('node', [join(repo, 'scripts', 'cap-shot.mjs'),
    `http://127.0.0.1:${PORT}/`, out, String(WAIT_MS)],
    { cwd: repo, env: { ...process.env, CAPGPU: '1' }, stdio: 'inherit' });

  // 3) Find the last [OBS] line and parse it.
  assert.ok(existsSync(logPath), `no console log written at ${logPath}`);
  const lines = readFileSync(logPath, 'utf8').split('\n');
  const obsLine = [...lines].reverse().find((l) => /\[OBS\]\s*\{/.test(l));
  assert.ok(obsLine, '[OBS] line was never emitted — observe() produced nothing');

  const jsonText = obsLine.slice(obsLine.indexOf('{'));
  let state;
  assert.doesNotThrow(() => { state = JSON.parse(jsonText); },
    `[OBS] payload is not valid JSON:\n${jsonText}`);

  // 4) Spec §4 top-level shape.
  assert.equal(typeof state.frame, 'number', 'missing self.frame');
  assert.ok(state.self && typeof state.self === 'object', 'missing self');
  assert.equal(typeof state.self.cash, 'number', 'missing self.cash');
  assert.ok(state.self.power && typeof state.self.power === 'object', 'missing self.power');
  assert.equal(typeof state.self.power.produced, 'number', 'missing self.power.produced');
  assert.equal(typeof state.self.power.consumed, 'number', 'missing self.power.consumed');
  assert.equal(typeof state.self.power.surplus, 'number', 'missing self.power.surplus');
  assert.ok('faction' in state.self, 'missing self.faction');
  assert.ok(state.structures && typeof state.structures === 'object', 'missing structures');
  assert.ok(state.army && typeof state.army === 'object', 'missing army');
  assert.equal(typeof state.army.total, 'number', 'missing army.total');
  assert.ok(state.army.by_type && typeof state.army.by_type === 'object', 'missing army.by_type');
  assert.ok(Array.isArray(state.army.teams), 'missing army.teams[]');
  assert.ok(state.map && Array.isArray(state.map.regions), 'missing map.regions[]');
  assert.ok(state.map.regions.length > 0, 'map.regions is empty (region derivation broken)');
  assert.ok(state.enemy && typeof state.enemy === 'object', 'missing enemy');
  assert.ok(Array.isArray(state.enemy.players), 'missing enemy.players[]');

  // The local player owns a base at start.
  assert.ok(Object.keys(state.structures).length > 0,
    'self has no structures — bridge player selection likely picked the neutral slot');

  // 5) FOG GATING: for every enemy, the fog-limited tallies must count ONLY objects
  // that were actually listed as visible (no fogged object leaked into the counts),
  // and at this unscouted early frame the enemy should be entirely fogged (empty).
  let totalVisibleAcrossEnemies = 0;
  for (const e of state.enemy.players) {
    const seen = e.last_seen || {};
    const structSeen = seen.structures_seen || {};
    const armySeen = seen.army_seen || {};
    const listed = Object.values(structSeen).reduce((a, b) => a + b, 0)
                 + Object.values(armySeen).reduce((a, b) => a + b, 0);
    assert.equal(e.visible_objects, listed,
      `enemy ${e.player}: visible_objects=${e.visible_objects} but ${listed} objects listed — a fogged object leaked past the shroud gate`);
    totalVisibleAcrossEnemies += listed;
  }
  assert.equal(totalVisibleAcrossEnemies, 0,
    'fog violation: unscouted enemy objects are visible at the start frame (shroud gate not enforced)');

  console.log('ok — [OBS] JSON has all §4 keys and the enemy section respects fog');
  console.log(jsonText);
} catch (e) {
  failure = e;
} finally {
  try { srv.kill('SIGKILL'); } catch { /* ignore */ }
  await sleep(300);
}
if (failure) { console.error(failure.message || failure); process.exit(1); }
