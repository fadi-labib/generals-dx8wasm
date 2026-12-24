// SPDX-License-Identifier: GPL-3.0-or-later
// Multiplayer over a LOSSY link, and the recovery ladder a lossy link is supposed to trigger.
//
// OPEN-ITEMS §3: "Reconnect under real packet loss — clean drop/rejoin is covered; lossy links are
// not (the ICE-restart path only runs when a connection actually degrades)." That is the gap. The
// existing mp-mesh-n reconnect check closes a peer's page, which is an explicit teardown: it goes
// down the onClose path and never touches `_onPeerDead` -> `restartIce()` -> `verifyAlive()` ->
// re-dial. So the entire recovery ladder had never run.
//
// Loss is injected in web-mp/signaling.js (window.gxNetLoss, test-only, default 0) on BINARY frames
// only — which includes the keepalive ping/pong, so a brownout looks to the stack exactly like a
// silent peer. JSON control frames are left intact on purpose, to isolate "lossy media path" from
// "broken signaling handshake".
//
// Three questions, in increasing severity:
//   1. does moderate loss (30%) leave the link ALONE? A false "dead" declaration on a merely lossy
//      link would be worse than the loss: it would tear down and re-dial a working channel. The
//      keepalive threshold is 3 misses at 2 s, and a ping AND its pong must both survive, so at 30%
//      per-frame loss a single round trip survives ~49% of the time — genuinely close to the edge.
//   2. does a total brownout (100% for longer than 3 misses) trigger the ladder rather than
//      silently stalling? The oracle is the lobby's own status strings, which name the rung
//      ("recovering…", "restored") — not "it looked fine afterwards".
//   3. does the pair actually carry datagrams again once the link comes back?
//
// This drives the transport directly (no engine, no GUI) like mp-mesh-n, so it is deterministic and
// fast: gxNet/gxLobby are plain main-thread JS available at page load.
//
// Usage: node web-runtime/mp-loss-test.mjs
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

// Repo root, resolved from this file -- never a hardcoded absolute path.
// See docs/archive/RESULTS-2026-08-06-hardcoded-paths.md.
// Resolved via URL rather than path.join like its sibling harnesses, because `join` is already
// taken in this file: line ~103 binds it to the JOINING PEER. Importing node:path's join here
// is a redeclaration SyntaxError, not a shadow -- both are top-level consts.
const ENG = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.PORT || 8134);
const PROBE_HANDLE = 777;
const PROBE_PORT = 9999;
const MESH_TIMEOUT = Number(process.env.MESH_TIMEOUT || 60000);
// Keepalive: 2 s interval, dead at 3 misses -> ~6 s to declare death. Then the ladder gets
// GX_REDIAL_AFTER_MS (8 s) for ICE restart and another 8 s for a re-dial. 24 s of blackout is
// comfortably past the death threshold while leaving the ladder room to run inside the window.
const BROWNOUT_MS = Number(process.env.BROWNOUT_MS || 24000);
const RECOVER_MS = Number(process.env.RECOVER_MS || 45000);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const srv = spawn('node', ['scripts/serve-game.mjs'], {
  cwd: ENG, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore',
});
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch {} });
await sleep(1500);

const browser = await chromium.launch({
  headless: true, executablePath: '/usr/bin/google-chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});

async function newPeer(label) {
  const ctx = await browser.newContext({ viewport: { width: 640, height: 480 } });
  const p = await ctx.newPage();
  p.__status = [];
  // Transport only, no engine (see header) — but gxNet.send() copies out of the engine's HEAPU8,
  // so supply a stand-in before any page script runs. Without it this test passes or fails on
  // whether engine boot happened to get that far first; see the same note in mp-mesh-n.mjs.
  await p.addInitScript(() => { if (typeof window.HEAPU8 === 'undefined') window.HEAPU8 = new Uint8Array(64); });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 30000 });
  await p.waitForFunction(() => window.gxNet && window.gxLobby && window.gxGenRoomKey, null, { timeout: 30000 });
  // The lobby's own status strings name which recovery rung ran; capture them as the oracle.
  await p.evaluate(() => {
    window.__status = [];
    const prev = window.gxLobby.onStatus;
    window.gxLobby.onStatus = (t) => { window.__status.push(t); if (prev) prev(t); };
  });
  return p;
}
const status = (p) => p.evaluate(() => window.__status.slice());
const peerCount = (p) => p.evaluate(() => window.gxNet.peers.size);
const bindProbe = (p) => p.evaluate(({ h, port }) => window.gxNet.bind(h, 0, port), { h: PROBE_HANDLE, port: PROBE_PORT });
const vipOf = (p) => p.evaluate(() => window.gxNet.myVip >>> 0);
const drain = (p) => p.evaluate(({ h }) => {
  const s = window.gxNet.sockets.get(h);
  if (!s) return 0;
  const n = s.queue.length; s.queue.length = 0; return n;
}, { h: PROBE_HANDLE });
const sendN = (p, dstIP, n) => p.evaluate(({ h, dst, port, n }) => {
  for (let i = 0; i < n; i++) window.gxNet.send(h, dst >>> 0, port, 0, 8);
}, { h: PROBE_HANDLE, dst: dstIP, port: PROBE_PORT, n });
const setLoss = (p, cfg) => p.evaluate((c) => { window.gxNetLoss = c; }, cfg);
const lossCounters = (p) => p.evaluate(() => {
  let inn = 0, out = 0;
  for (const e of window.gxLobby.peersBySig.values()) {
    inn += e.peer.lossDroppedIn || 0; out += e.peer.lossDroppedOut || 0;
  }
  return { inn, out };
});

console.log(`booting 2 peers on http://127.0.0.1:${PORT}/`);
const host = await newPeer('host');
const join = await newPeer('joiner');
const key = await host.evaluate(() => { const k = window.gxGenRoomKey(); window.gxLobby.host(k); return k; });
await join.evaluate((k) => window.gxLobby.join(k), key);
console.log(`  room key: ${key}`);

let formed = false;
for (let t = 0; t < MESH_TIMEOUT && !formed; t += 2000) {
  await sleep(2000);
  formed = (await peerCount(host)) === 1 && (await peerCount(join)) === 1;
}
if (!formed) { console.error('MESH DID NOT FORM — signaling flake, re-run before calling this a bug'); await browser.close(); process.exit(2); }
await bindProbe(host); await bindProbe(join);
const hostVip = await vipOf(host); const joinVip = await vipOf(join);

// ---- 1. baseline delivery ----
console.log('\n1. baseline (no loss)');
await drain(join);
await sendN(host, joinVip, 100);
await sleep(1500);
const baseline = await drain(join);
check(baseline >= 90, `${baseline}/100 datagrams delivered with no loss injected`);

// ---- 2. moderate loss must not tear the link down ----
console.log('\n2. 30% inbound loss on the joiner (link must survive, not flap)');
const statusBefore = (await status(host)).length;
await setLoss(join, { in: 0.3, out: 0 });
await drain(join);
await sendN(host, joinVip, 300);
await sleep(2000);
const lossy = await drain(join);
const dropped = await lossCounters(join);
check(lossy > 150 && lossy < 290,
  `${lossy}/300 delivered under 30% loss (partial, as intended; peer counted ${dropped.inn} inbound drops)`);
// Ride it out for several keepalive cycles: 3 misses at 2 s is ~6 s, so 14 s is more than two
// chances to falsely declare death.
await sleep(14000);
check(await peerCount(host) === 1 && await peerCount(join) === 1,
  'both peers still hold their channel after 14s of 30% loss');
const churn = (await status(host)).slice(statusBefore).filter((s) => /lost|recover/i.test(s));
check(churn.length === 0, `no false recovery churn under moderate loss (${churn.length} events${churn.length ? ': ' + churn.join(' | ') : ''})`);

// ---- 3. total brownout must trigger the ladder ----
console.log(`\n3. total brownout: 100% inbound loss on the joiner for ${BROWNOUT_MS / 1000}s`);
const statusPreBrownout = (await status(host)).length;
const joinStatusPre = (await status(join)).length;
await setLoss(join, { in: 1, out: 0 });
await sleep(BROWNOUT_MS);
const hostSaw = (await status(host)).slice(statusPreBrownout);
const joinSaw = (await status(join)).slice(joinStatusPre);
const sawDeath = [...hostSaw, ...joinSaw].filter((s) => /lost|recover/i.test(s));
check(sawDeath.length > 0,
  `the stack noticed the degraded link (${sawDeath.length} status events)`);
if (sawDeath.length) console.log('    ' + sawDeath.slice(0, 4).join('\n    '));

// ---- 4. and the link must come back ----
console.log('\n4. loss lifted — does the ladder finish and traffic resume?');
await setLoss(join, { in: 0, out: 0 });
let back = false;
for (let t = 0; t < RECOVER_MS && !back; t += 2000) {
  await sleep(2000);
  back = (await peerCount(host)) === 1 && (await peerCount(join)) === 1;
}
check(back, `both peers hold a channel again within ${RECOVER_MS / 1000}s of the link healing`);
const hostAfter = (await status(host)).slice(statusPreBrownout);
const joinAfter = (await status(join)).slice(joinStatusPre);
const restored = [...hostAfter, ...joinAfter].filter((s) => /restored|open/i.test(s));
check(restored.length > 0, `the lobby reported the link back (${restored.length}: ${restored.slice(0, 2).join(' | ')})`);

if (back) {
  await drain(join); await drain(host);
  await sendN(host, joinVip, 100);
  await sleep(1500);
  const afterHeal = await drain(join);
  check(afterHeal >= 90, `${afterHeal}/100 datagrams delivered again after recovery (host -> joiner)`);
  await sendN(join, hostVip, 100);
  await sleep(1500);
  const reverse = await drain(host);
  check(reverse >= 90, `${reverse}/100 delivered in the reverse direction (joiner -> host)`);
}

// ---- 5. a SHORT brownout, which is the only way to reach ladder phase 1 ----
// The 24 s blackout above necessarily outlives the 8 s ICE-restart window, so it can only ever
// recover by full re-dial — and a re-dial is observable as a fresh "Channel … open." A brownout
// that is long enough to trip the 3-miss death (~6 s) but heals inside the restart window is the
// only case where `restartIce()` + `verifyAlive()` can be the thing that saves the link. Which rung
// wins is REPORTED rather than asserted: recovery is the requirement, the rung is the finding.
// Inject on the HOST this time, not the joiner. `_onPeerDead` only attempts `restartIce()` when
// `initiator` is true, and the host is the initiator toward each joiner — so whichever side
// notices the death decides whether phase 1 is even reachable. Blinding the joiner (phases 3-4)
// makes the JOINER notice first, and a joiner skips straight to re-dial by design. Blinding the
// host is the only arrangement in which an ICE restart can be the thing that saves the link.
console.log('\n5. short brownout (8s) on the HOST (the initiator) — can ICE restart alone recover it?');
const preShort = (await status(host)).length;
const preShortJoin = (await status(join)).length;
await setLoss(host, { in: 1, out: 0 });
await sleep(8000);
await setLoss(host, { in: 0, out: 0 });
let backShort = false;
for (let t = 0; t < 40000 && !backShort; t += 2000) {
  await sleep(2000);
  backShort = (await peerCount(host)) === 1 && (await peerCount(join)) === 1;
}
check(backShort, 'the pair recovered from the short brownout');
const shortEvents = [...(await status(host)).slice(preShort), ...(await status(join)).slice(preShortJoin)];
const noticed = shortEvents.filter((s) => /lost|recover/i.test(s));
const freshChannel = shortEvents.filter((s) => /Channel to .* open/i.test(s));
console.log(`    status events: ${shortEvents.length}, death/recovery: ${noticed.length}, fresh channels: ${freshChannel.length}`);
// The lobby now names the rung outright ("ICE restart on … recovered the link." / "did not
// recover it."), so this no longer has to infer it from whether a fresh channel appeared.
const iceLines = shortEvents.filter((s) => /ICE restart/i.test(s));
if (iceLines.length) console.log('    ' + iceLines.join('\n    '));
if (noticed.length === 0) {
  console.log('    RUNG: none — 8s of blackout did not even trip the keepalive death threshold');
} else if (iceLines.some((s) => /recovered the link/i.test(s))) {
  console.log('    RUNG: phase 1 — ICE restart recovered the same connection');
} else if (freshChannel.length === 0) {
  console.log('    RUNG: unclear — recovered with no fresh channel and no ICE-restart success line');
} else {
  console.log('    RUNG: phase 2 — full re-dial (a fresh channel opened), ICE restart did not save it');
}
if (backShort) {
  await drain(join);
  await sendN(host, joinVip, 100);
  await sleep(1500);
  const afterShort = await drain(join);
  check(afterShort >= 90, `${afterShort}/100 delivered after the short brownout`);
}

await browser.close();
srv.kill('SIGKILL');
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: mp-loss-test — ${failures.length} failure(s)`);
if (failures.length) { failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
