// SPDX-License-Identifier: GPL-3.0-or-later
// Task 8.1 — scripted-agent end-to-end acceptance.
// Exercises the FULL stack the way a real LLM would: an MCP client calls the
// MCP server's tools, which forward over the live /control WebSocket to the
// booted wasm game and back.
//
//   MCP Client (this test)  --in-memory MCP-->  mcp-server.mjs
//     --control.send-->  /control WS  -->  browser gxControl  -->
//     wasm ControlBridge  -->  observe()/apply()  -->  reply back up as tool result
//
// It boots serve-game.mjs in-process, launches headless Chrome at the game URL
// (so the tab connects to /control), waits for the skirmish to load, then runs a
// fixed general's loop (observe -> build -> teams -> scout -> attack -> wait) a
// few times. Acceptance (minimal, per plan): every tool call round-trips, the
// observation is a valid spec-§4 object every cycle, and at least one write op
// is accepted by the bridge.
//
// Run: node tools/mcp-general/test/e2e.scripted.test.mjs
// (Requires system google-chrome + a built build/wasm-engine/GeneralsMD.)
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { bridgeExtra } from './lib/bridge-extra.mjs';
import { parseResult } from './lib/result.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const buildJs = join(repo, 'build', 'wasm-engine', 'GeneralsMD', 'GeneralsXZH.js');
assert.ok(existsSync(buildJs), `build not found (${buildJs}) — run scripts/build-engine.sh z_generals`);

const PORT = Number(process.env.PORT || 8171);
const MAP = process.env.MAP || 'Maps\\Alpine Assault.map';
const BOOT_MS = Number(process.env.E2E_BOOT_MS || 240000);
const STEP_MS = Number(process.env.E2E_STEP_MS || 90000);
const CYCLES = Number(process.env.E2E_CYCLES || 2);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.env.PORT = String(PORT);
process.env.MAP = MAP;
// The engine bridge is opt-in: default to -control (bridge only, human in slot 0, real
// time) so this E2E runs against any engine build. EXTRA=-bridge from the caller's env
// runs it against the full Phase 4 setup instead (bridge-player slot, opponent, slow-mo).
process.env.EXTRA = bridgeExtra();

// 1) Boot game server + control channel in-process, build the MCP server on it,
//    and connect an in-process MCP client to it.
const { control } = await import(pathToFileURL(join(repo, 'scripts', 'serve-game.mjs')).href);
const { createMcpServer } = await import(pathToFileURL(join(here, '..', 'mcp-server.mjs')).href);

const mcp = createMcpServer({ control });
const [clientT, serverT] = InMemoryTransport.createLinkedPair();
await mcp.connect(serverT);
const client = new Client({ name: 'scripted-general', version: '0.0.0' }, { capabilities: {} });
await client.connect(clientT);

// 2) Headless Chrome (mirrors scripts/cap-shot.mjs) so the game tab loads /control.
const cdpPort = 9333 + Math.floor((Date.now() % 500));
const prof = mkdtempSync(join(tmpdir(), 'e2e-'));
const chrome = spawn('google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
  '--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu',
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
    try { const r = await fetch(`http://127.0.0.1:${cdpPort}/json/version`); target = (await r.json()).webSocketDebuggerUrl; } catch { /* retry */ }
    if (!target) await sleep(250);
  }
  if (!target) throw new Error('chrome debug endpoint never came up');
  const ws = new WebSocket(target); cdpWs = ws;
  let id = 0; const pending = new Map();
  const send = (method, params = {}, sessionId) => new Promise((res) => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params, sessionId })); });
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
    if (m.method === 'Runtime.consoleAPICalled') consoleLines.push((m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
  };
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` }, sessionId);
}

// Task 5 measurement: largest get_game_state data size and report size seen this run.
let maxGameStateDataBytes = 0;
let maxGameStateReportBytes = 0;

// Call a tool, retrying until the bridge answers (early calls can reject/timeout
// before the match is fully in-game). Returns the parsed JSON tool result.
async function tool(name, args, deadlineMs = STEP_MS) {
  const end = Date.now() + deadlineMs;
  let lastErr;
  while (Date.now() < end) {
    const res = await client.callTool({ name, arguments: args });
    if (res.isError) { lastErr = res.content?.[0]?.text; await sleep(2000); continue; }
    try {
      const parsed = parseResult(res);
      const textBytes = res.content?.[0]?.text?.length ?? 0;
      const dataBytes = res.content?.[1]?.text?.length ?? 0;
      console.error(`bytes ${name} text=${textBytes} data=${dataBytes}`);
      if (name === 'get_game_state') {
        maxGameStateDataBytes = Math.max(maxGameStateDataBytes, dataBytes);
        maxGameStateReportBytes = Math.max(maxGameStateReportBytes, textBytes);
      }
      return parsed;
    } catch (e) { lastErr = e.message; await sleep(1000); }
  }
  throw new Error(`tool ${name} never succeeded within ${deadlineMs}ms (last: ${lastErr}). ` +
    `console tail:\n${consoleLines.slice(-12).join('\n')}`);
}

function assertObservation(r) {
  assert.ok(r && typeof r === 'object', 'observation not an object');
  assert.equal(typeof r.frame, 'number', 'missing frame');
  assert.ok(r.self && typeof r.self.cash === 'number', 'missing self.cash');
  assert.ok(r.army && typeof r.army.total === 'number', 'missing army.total');
  assert.ok(r.map && Array.isArray(r.map.regions) && r.map.regions.length > 0, 'missing map.regions');
  assert.ok(r.enemy && Array.isArray(r.enemy.players), 'missing enemy.players');
}

try {
  await cdpConnect();

  // Wait for the match to load.
  const bootDeadline = Date.now() + BOOT_MS;
  let up = false;
  while (Date.now() < bootDeadline && !up) {
    if (consoleLines.some((l) => /\[BRIDGE\]\s+\d+\s+regions derived/.test(l))) up = true; else await sleep(1000);
  }
  assert.ok(up, `match never loaded within ${BOOT_MS}ms. console tail:\n${consoleLines.slice(-12).join('\n')}`);

  // First observation (retry until the render-loop bridge answers).
  const first = await tool('get_game_state', {}, BOOT_MS - (Date.now() - (bootDeadline - BOOT_MS)));
  assertObservation(first);
  const listed = await tool('list_regions', {});
  const region = listed.regions.includes('Player_2_Start') ? 'Player_2_Start' : listed.regions[0];

  let acceptedWrites = 0, acceptedTeams = 0;
  const callLog = [];
  for (let c = 0; c < CYCLES; c++) {
    const obs = await tool('get_game_state', {});
    assertObservation(obs);
    callLog.push(`cycle ${c}: frame=${obs.frame} cash=${obs.self.cash} army=${obs.army.total}`);

    const build = await tool('set_build_priorities', { order: ['power_plant', 'war_factory', 'barracks'] });
    if (build.accepted) acceptedWrites++;

    const teams = await tool('set_team_priorities', { teams: [{ unit: 'crusader_tank', priority: 8 }] });
    if (teams.accepted) { acceptedWrites++; acceptedTeams++; }

    const scout = await tool('scout', { region });
    assert.ok(typeof scout.accepted === 'boolean', 'scout has no accepted field');

    const atk = await tool('attack', { target_region: region });
    assert.ok(typeof atk.accepted === 'boolean', 'attack has no accepted field');

    const waited = await tool('wait', { seconds: 3 });
    assert.equal(waited.accepted, true, 'wait should always accept');
    assert.equal(typeof waited.waited_game_seconds, 'number', 'wait should report waited_game_seconds');
    assert.ok(waited.state && typeof waited.state.frame === 'number', 'wait should return a final state with a frame');
  }

  // Acceptance: every tool round-tripped (no throw above), observations were
  // valid every cycle, and at least one write op was accepted by the bridge.
  assert.ok(acceptedWrites > 0, 'no write op was accepted across the run — bridge apply() not taking effect');
  // The schema's unit enum must resolve against the bridge AI's faction (China): a USA-only
  // table once made every set_team_priorities call fail while this test stayed green.
  assert.ok(acceptedTeams > 0, 'set_team_priorities was never accepted — unit enum does not map to the bridge faction');

  console.log('ok — scripted general drove the full MCP -> control -> game loop');
  for (const l of callLog) console.log('  ' + l);
  console.log(`  accepted write ops: ${acceptedWrites}`);
  console.log(`  largest get_game_state data bytes: ${maxGameStateDataBytes}`);
  console.log(`  largest get_game_state report bytes: ${maxGameStateReportBytes}`);
} catch (e) {
  failure = e;
} finally {
  try { await client.close(); } catch { /* ignore */ }
  try { cdpWs && cdpWs.close(); } catch { /* ignore */ }
  try { chrome.kill('SIGKILL'); } catch { /* ignore */ }
  await sleep(300);
}

if (failure) { console.error(failure.message || failure); process.exit(1); }
process.exit(0);
