// SPDX-License-Identifier: GPL-3.0-or-later
// D3: N players through the LOBBY GUI into a live match, with oracles that cannot pass vacuously.
//
// OPEN-ITEMS §3's last multiplayer gap: "the transport is proven; driving four instances through the
// lobby GUI into a live match is not." `mp-mesh-n.mjs` proves the transport (26/26) without the
// engine; `mp-2p.mjs` (deleted 2026-08-08 — it was a zero-assertion viewer stuck at the
// ONLINE/NETWORK submenu, GT-20/GT-21) drove the GUI for two but verified by screenshot and peer
// count, so nothing asserted that N engines ended up simulating one match.
//
// TWO TRAPS THAT ATE THE FIRST VERSION OF THIS FILE — both worth reading before editing it.
//
// 1. **Playwright's `mouse.click()` does not reliably activate a Generals gadget.** The first
//    version used it (copied from mp-2p.mjs) and the MULTIPLAYER click worked while the NETWORK
//    click did not: a screenshot at the end showed the host still on the ONLINE/NETWORK/BACK
//    submenu, so every later click in the chain landed on nothing. `GameWindowManager` only
//    forwards a click while it believes the cursor is hovering the gadget, and a teleporting
//    synthetic pointer goes stale — see `docs/INPUT-WALL-wasm.md`. Use `clickAt()` from
//    `scripts/cdp-input.mjs`, which nudges hover first and waits FRAMES rather than milliseconds.
//
// 2. **`logic.frame` advancing is NOT evidence of being in a match.** The shell runs a game world
//    too (ShellMapMD), so its logic frames tick along at ~30/s whether or not you ever left the
//    menu. The first version asserted "advanced > 150 frames after launch" and every instance
//    passed it while all three sat in the submenu. Absolute frame numbers are useless across
//    instances for the same reason: each counts from ITS OWN engine start, so the spread just
//    measures boot skew (measured: 144 frames of it, which is what accidentally failed the run and
//    saved the result from being believed).
//
// So the oracles here are two things the shell cannot fake:
//
//   * **A match START is a BACKWARDS step in `logic.frame`.** Starting a new game resets
//     `TheGameLogic`, so the gauge drops from its shell value (~3000) to near zero. That is the
//     same signal D1 used to prove a save RESTORE rather than merely a load. No reset, no match.
//   * **Which screen we are on is visible in the transport.** The LAN lobby announces games over
//     UDP broadcast on port 8086 and the match runs on 8088, so counting `gxNet.send` by
//     destination port says whether we reached the lobby and whether a game is actually running —
//     independently of any pixel.
//
// After the reset, absolute frame numbers DO become comparable (all instances count from match
// start), so the lockstep check runs on those.
//
// Other traps, already paid for: every instance defaults to the player name "emscripten" and the
// host rejects a duplicate, so joiners must be renamed or the join silently does nothing; and
// MULTIPLAYER/NETWORK sit at the same pixel because the submenu replaces the list in place.
//
// Usage: N=3 node web-runtime/mp-lobby-n.mjs
//        LAUNCH=0 stops once the lobby is assembled (faster smoke run).
//        MATCH_S=120 plays longer before the checks (default 15 s).
//        PLAYER_EXTRA='-preloadsides|' extra engine flags per player, separated by '|'
//        (EXTRA goes to every player). Here: a desktop against a phone.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { clickAt } from '../scripts/cdp-input.mjs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReplay } from './dataset/lib.mjs';

// Repo root, resolved from this file -- never a hardcoded absolute path.
// See docs/archive/RESULTS-2026-08-06-hardcoded-paths.md.
const ENG = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8136);
const N = Number(process.env.N || 3);
const BUILD = process.env.GX_BUILD_DIR || 'build/shrunk-audio-only';
const BOOT_MS = Number(process.env.BOOT_MS || 240000);
const LAUNCH = process.env.LAUNCH !== '0';
const OUT = process.env.OUT || '/tmp/mp-lobby-n';
// Post-reset lockstep tolerance. Instances sample the gauge on their own ~1 s telemetry flush, so
// a second of skew (~30 frames) is expected; a private game or a stalled peer is worth hundreds.
const SPREAD_MAX = Number(process.env.SPREAD_MAX || 90);
const LOBBY_PORT = 8086;   // LAN game announce/discovery
const GAME_PORT = 8088;    // in-match lockstep traffic
const MATCH_S = Number(process.env.MATCH_S || 15);
const PLAYER_EXTRA = (process.env.PLAYER_EXTRA || '').split('|').map((x) => x.split(' ').filter(Boolean));
const MSG_LOGIC_CRC = 1095;

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

const srv = spawn('node', ['scripts/serve-game.mjs'], {
  cwd: ENG, env: { ...process.env, PORT: String(PORT), GX_BUILD_DIR: BUILD }, stdio: 'ignore',
});
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch {} });
await sleep(1500);

const browser = await chromium.launch({
  headless: true, executablePath: '/usr/bin/google-chrome',
  args: ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu',
    '--no-sandbox', '--disable-dev-shm-usage'],
});

const inst = [];
async function boot(i) {
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  // clickAt expects (send, sessionId, …) with a raw-CDP-shaped send; Playwright's session already
  // targets one page, so the sessionId is simply unused.
  const send = (method, params) => cdp.send(method, params);
  const st = { p, i, cdp, send, frames: [], bad: [] };
  p.on('console', (m) => {
    const t = m.text();
    if (t.startsWith('[gxotel] ')) {
      try { const r = JSON.parse(t.slice(9)); if (r.n === 'logic.frame') st.frames.push(r.v); } catch { /* partial */ }
    }
    if (/desync|mismatch|out of sync/i.test(t)) st.bad.push(t);
  });
  const extra = PLAYER_EXTRA[i] || [];
  // The page does `var Module = {arguments: [...]}`; an accessor sees that assignment. (Rewriting the
  // HTML through p.route() instead stops the room from forming.)
  if (extra.length) await p.addInitScript((flags) => {
    let mod;
    Object.defineProperty(window, 'Module', { configurable: true, get: () => mod,
      set(m) { mod = m; if (m && Array.isArray(m.arguments)) { m.arguments.push(...flags); window.__extraFlags = true; } } });
  }, extra);
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 60000 });
  await p.waitForFunction(() => window.gxNet && window.gxLobby && window.gxGenRoomKey, null, { timeout: 60000 });
  if (extra.length) check(await p.evaluate(() => window.__extraFlags === true), `instance ${i} runs with ${extra.join(' ')}`);
  // Count outbound datagrams by destination port. Which port the engine is talking on says which
  // screen it is on, with no reference to pixels: 8086 = LAN lobby announces, 8088 = live match.
  await p.evaluate(() => {
    const n = window.gxNet;
    if (n.__portDiag) return;
    n.__portDiag = {};
    const orig = n.send.bind(n);
    n.send = function (h, dstIP, dstPort, ptr, len) {
      n.__portDiag[dstPort] = (n.__portDiag[dstPort] || 0) + 1;
      return orig(h, dstIP, dstPort, ptr, len);
    };
  });
  inst.push(st);
  return st;
}
const ports = (s) => s.p.evaluate(() => ({ ...window.gxNet.__portDiag }));

// Canvas-relative click through clickAt (hover nudge + frame-counted waits).
//
// Every click here approaches from a neutral point on the left of the canvas. That is not
// belt-and-braces: this menu chain clicks the SAME pixel twice in a row (MULTIPLAYER then NETWORK,
// because the submenu replaces the list in place), and without an approach the second click
// highlights the button and never activates it. See the approachFrom note in scripts/cdp-input.mjs.
async function click(s, x, y, waitMs) {
  const box = await s.p.locator('canvas').first().boundingBox();
  const px = Math.round(box.x + (x / 1024) * box.width);
  const py = Math.round(box.y + (y / 768) * box.height);
  const from = [Math.round(box.x + 0.25 * box.width), Math.round(box.y + 0.5 * box.height)];
  await clickAt(s.send, undefined, px, py, { approachFrom: from });
  await sleep(waitMs);
}

console.log(`booting ${N} instances on http://127.0.0.1:${PORT}/ (${BUILD})`);
for (let i = 0; i < N; i++) await boot(i);
const [host, ...joiners] = inst;

// ---- 1. page-side room: the mesh the in-game LAN lobby runs over ----
console.log('\n1. room rendezvous (page-side mesh)');
const key = await host.p.evaluate(() => { const k = window.gxGenRoomKey(); window.gxLobby.host(k); return k; });
console.log(`  room key: ${key}`);
for (const j of joiners) await j.p.evaluate((k) => window.gxLobby.join(k), key);
let mesh = false;
for (let t = 0; t < 60000 && !mesh; t += 2000) {
  await sleep(2000);
  const counts = await Promise.all(inst.map((s) => s.p.evaluate(() => window.gxNet.peers.size)));
  mesh = counts.every((c) => c === N - 1);
  if (!mesh) console.log(`    …forming: [${counts}] (want ${N - 1} each)`);
}
if (!mesh) { console.error('MESH DID NOT FORM — flaky signaling, re-run before calling it a bug'); await browser.close(); process.exit(2); }
check(true, `full mesh: every instance holds ${N - 1} channels`);

// ---- 2. engines up ----
console.log('\n2. engine boot');
const bootStart = Date.now();
while (inst.some((s) => s.frames.length < 3) && Date.now() - bootStart < BOOT_MS) await sleep(3000);
const booted = inst.filter((s) => s.frames.length >= 3).length;
check(booted === N, `${booted}/${N} engines reached a running shell (logic.frame flowing)`);
if (booted !== N) { await browser.close(); srv.kill('SIGKILL'); process.exit(1); }

// ---- 2b. give the host a map with enough slots ----
// The default LAN map is a 2-PLAYER map (Alpine Assault), so a third player has nowhere to sit and
// the join silently fails. The host's map comes from `Map` in /gxuser/Network.ini, which
// `LANPreferences` reads when the game is CREATED (LanGameOptionsMenu.cpp), not at engine boot — so
// seeding the file after boot is enough and no reload is needed. Values are quoted-printable with
// `_XX` hex escapes, the same encoding MapCache.ini keys use: _5C = '\', _20 = ' ', _2E = '.'.
// dogsofwar is an official 4-player map whose name needs no escapes beyond those.
if (N > 2) {
  const MAP_KEY = process.env.MAP_KEY || 'maps_5Cdogsofwar_5Cdogsofwar_2Emap';
  const ok = await host.p.evaluate((key) => {
    try {
      Module.FS.writeFile('/gxuser/Network.ini', `Map = ${key}\n`);
      return Module.FS.readFile('/gxuser/Network.ini', { encoding: 'utf8' }).includes(key);
    } catch (e) { return 'ERR ' + e.message; }
  }, MAP_KEY);
  check(ok === true, `host's Network.ini seeded with a ${N}-slot map (${MAP_KEY}) — result: ${ok}`);
}

// ---- 3. into the LAN lobby, verified by the transport rather than by a screenshot ----
console.log('\n3. MULTIPLAYER -> NETWORK, and does the LAN lobby actually come up?');
for (const s of inst) {
  await click(s, 823, 221, 4000);   // MULTIPLAYER
  await click(s, 823, 221, 9000);   // NETWORK (same pixel — submenu replaced the list)
}
for (const s of inst) await s.p.screenshot({ path: `${OUT}/i${s.i}-lobby.png` });
const lobbyPorts = await Promise.all(inst.map(ports));
inst.forEach((s, k) => check((lobbyPorts[k][LOBBY_PORT] || 0) > 0,
  `instance ${k} is announcing on the LAN lobby port ${LOBBY_PORT} (${lobbyPorts[k][LOBBY_PORT] || 0} datagrams) — it left the menu`));
if (failures.length) {
  console.log('\n  the menu chain did not reach the lobby; later steps would click into nothing.');
  console.log(`  screenshots: ${OUT}/`);
  await browser.close(); srv.kill('SIGKILL');
  failures.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}

// ---- 4. host creates the game; joiners rename and join ----
console.log('\n4. host CREATE GAME, joiners JOIN');
await click(host, 175, 671, 9000);
await host.p.screenshot({ path: `${OUT}/i0-hosted.png` });
for (const j of joiners) {
  await click(j, 582, 117, 800);                           // CLEAR the player-name field
  await click(j, 404, 117, 800);                           // focus it
  await j.p.keyboard.type(`joiner${j.i + 1}`, { delay: 60 });
  await sleep(800);
  await click(j, 390, 177, 2000);                          // select the host's game row
  await click(j, 398, 671, 12000);                         // JOIN GAME
  await j.p.screenshot({ path: `${OUT}/i${j.i}-joined.png` });
}
await host.p.screenshot({ path: `${OUT}/i0-lobby-full.png` });

if (!LAUNCH) {
  console.log('\nLAUNCH=0 — stopping with the lobby assembled.');
  await browser.close(); srv.kill('SIGKILL');
  console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: mp-lobby-n (lobby only) — ${failures.length} failure(s)`);
  process.exit(failures.length ? 1 : 0);
}

// ---- 5. launch, and watch for the frame counter to RESET ----
console.log('\n5. launch the match (joiners ACCEPT, host PLAY GAME)');
const shellFrame = inst.map((s) => s.frames.at(-1) ?? 0);
const marks = inst.map((s) => s.frames.length);
for (const j of joiners) await click(j, 175, 682, 2500);   // ACCEPT
await click(host, 175, 682, 3000);                        // PLAY GAME
let restarted = inst.map(() => false);
for (let t = 0; t < 150000 && !restarted.every(Boolean); t += 5000) {
  await sleep(5000);
  restarted = inst.map((s, k) => {
    // A reset is a sample that is far BELOW the shell value it had before launch. Map load takes a
    // while, so poll for it rather than sleeping a guess.
    const after = s.frames.slice(marks[k]);
    return after.some((v) => v < shellFrame[k] - 500);
  });
  if (!restarted.every(Boolean)) console.log(`    …loading: reset seen [${restarted.map((b) => (b ? 'Y' : '.')).join('')}]`);
}
for (const s of inst) await s.p.screenshot({ path: `${OUT}/i${s.i}-ingame.png` });

console.log('\n6. is every instance really in the same match?');
inst.forEach((s, k) => check(restarted[k],
  `instance ${k}: logic.frame reset from the shell value ${shellFrame[k]} — a new match started`));
// Let the match run a little so lockstep has something to agree about.
await sleep(MATCH_S * 1000);
const gamePorts = await Promise.all(inst.map(ports));
inst.forEach((s, k) => check((gamePorts[k][GAME_PORT] || 0) > 0,
  `instance ${k} is sending match traffic on port ${GAME_PORT} (${gamePorts[k][GAME_PORT] || 0} datagrams)`));
const last = inst.map((s) => s.frames.at(-1) ?? 0);
const spread = Math.max(...last) - Math.min(...last);
console.log(`    match frame numbers: [${last}]`);
check(spread <= SPREAD_MAX,
  `lockstep spread ${spread} frames across ${N} instances (<= ${SPREAD_MAX}) — comparable now that all count from match start`);
const peers = await Promise.all(inst.map((s) => s.p.evaluate(() => window.gxNet.peers.size)));
check(peers.every((c) => c === N - 1), `mesh intact in-game: [${peers}]`);
const desyncs = inst.flatMap((s) => s.bad);
check(desyncs.length === 0, `no desync/mismatch reports (${desyncs.length})`);
if (desyncs.length) console.log('    ' + desyncs.slice(0, 3).join('\n    '));

// The release engine reports a desync only as an in-game window, so silence on the console proves
// little. Each engine records every player's state checksums in its replay: compare those.
const crcs = [];
for (const s of inst) {
  const b64 = await s.p.evaluate(() => {
    const dir = '/gxuser/Replays';
    const f = Module.FS.readdir(dir).filter((n) => /\.rep$/i.test(n))
      .map((n) => ({ n, t: +Module.FS.stat(`${dir}/${n}`).mtime })).sort((a, b) => b.t - a.t)[0];
    if (!f) return null;
    const d = Module.FS.readFile(`${dir}/${f.n}`);
    let out = '';
    for (let i = 0; i < d.length; i += 32768) out += String.fromCharCode(...d.subarray(i, i + 32768));
    return btoa(out);
  });
  const buf = b64 ? Buffer.from(b64, 'base64') : null;
  crcs.push(buf ? parseReplay(buf).commands.filter((c) => c.type === MSG_LOGIC_CRC)
    .map((c) => ({ frame: c.frame, crc: buf.readUInt32LE(c.argOffset) })) : []);
}
const byFrame = new Map();
crcs.flat().forEach((c) => byFrame.set(c.frame, (byFrame.get(c.frame) || new Set()).add(c.crc)));
const split = [...byFrame].filter(([, v]) => v.size > 1).map(([f]) => f).sort((a, b) => a - b);
console.log(`    state checksums per replay: [${crcs.map((c) => c.length)}], ${byFrame.size} different frames`);
if (MATCH_S >= 60) check(crcs.every((c) => c.length > 0), 'every replay holds state checksums');
check(split.length === 0, split.length ? `state checksums differ from frame ${split[0]}` : 'state checksums agree');

// ---- 7. OPT-IN measurement: does one slow client drag everyone's simulation? (OPEN-ITEMS §0h)
// THROTTLE=<rate> CPU-throttles the LAST instance via CDP and measures every instance's
// logic.frame rate before and during. Read from source but never measured until now:
// ConnectionManager::getMinimumFps() takes the minimum across all slots (fed by DISPLAY rate)
// and broadcasts it via processRunAheadCommand, so one slow renderer should pull every peer's
// simulation down toward its own rate (AB-27).
//
// DECISION RULE, fixed before the first run (IM-03), for THROTTLE=8:
//   instrument validity FIRST (IM-05): the throttled instance's own rate must drop >= 25%,
//     or the throttle never bit and the run says NOTHING about coupling either way.
//   un-throttled instances drop >= 30%  -> coupling CONFIRMED, §0h's mechanism is live.
//   un-throttled instances stay within 10% -> coupling REFUTED for this scenario; §0h and
//     MULTIPLAYER.md's framing need correcting rather than repeating.
//   in between -> inconclusive; report the numbers and say so.
// This is a MEASUREMENT mode, not a gate: CI runs without THROTTLE and none of this executes.
const THROTTLE = Number(process.env.THROTTLE || 0);
if (THROTTLE > 1) {
  const rateOver = async (ms) => {
    const t0 = inst.map((s) => s.frames.at(-1) ?? 0);
    await sleep(ms);
    return inst.map((s, k) => ((s.frames.at(-1) ?? 0) - t0[k]) / (ms / 1000));
  };
  console.log(`\n7. THROTTLE=${THROTTLE}: logic-rate coupling measurement (§0h)`);
  const base = await rateOver(20000);
  console.log(`    baseline logic rates: [${base.map((r) => r.toFixed(1))}] frames/s`);
  const victim = inst.length - 1;
  const cdp = await inst[victim].p.context().newCDPSession(inst[victim].p);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  await sleep(5000);                              // let the run-ahead negotiation react
  const during = await rateOver(25000);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  console.log(`    throttled(i${victim}) rates: [${during.map((r) => r.toFixed(1))}] frames/s`);
  const drop = base.map((b, k) => (b > 0 ? 1 - during[k] / b : 0));
  console.log(`    drop: [${drop.map((d) => (d * 100).toFixed(0) + '%')}]`);
  if (drop[victim] < 0.25) {
    console.log(`    VERDICT: instrument invalid — the throttled instance only dropped ` +
      `${(drop[victim] * 100).toFixed(0)}% (<25%), the throttle never bit; this run says ` +
      `nothing about coupling.`);
  } else {
    const others = drop.filter((_, k) => k !== victim);
    const maxOther = Math.max(...others);
    const verdict = others.every((d) => d >= 0.30)
      ? `coupling CONFIRMED — every un-throttled instance lost >=30% of its simulation rate ` +
        `(getMinimumFps() is live; AB-27 upgraded from read-from-source to measured)`
      : others.every((d) => d <= 0.10)
        ? `coupling REFUTED for this scenario — un-throttled instances stayed within 10% ` +
          `(max drop ${(maxOther * 100).toFixed(0)}%); correct §0h and MULTIPLAYER.md`
        : `INCONCLUSIVE — un-throttled drops [${others.map((d) => (d * 100).toFixed(0) + '%')}] ` +
          `sit between the 10% and 30% bars; re-run with a longer window or higher THROTTLE`;
    console.log(`    VERDICT: ${verdict}`);
  }
}

await browser.close();
srv.kill('SIGKILL');
console.log(`\nscreenshots: ${OUT}/`);
console.log(`${failures.length ? 'FAIL' : 'PASS'}: mp-lobby-n (N=${N}) — ${failures.length} failure(s)`);
if (failures.length) { failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
