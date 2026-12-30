// SPDX-License-Identifier: GPL-3.0-or-later
// Issue #38 instrumentation, exercised for real: a host and an invite-link joiner connect
// through gxLobby (local broker, no engine), and BOTH sides' connection reports are read back
// and asserted: a positive connect time (Host/Join to connected), the verified-by state, equal
// host codes, and the ICE path classification from getStats() (direct vs relayed, candidate
// types, consistency of the relayed flag). Also asserted: the formatted report contains no IP
// address (past the virtual 10.77.0.x vips), no broker URL host, and no fingerprint, because it
// is meant to be pasted into a public issue; and the console actually emitted an [mp-report]
// line, which is what a reporter on two home networks will be told to copy.
//
// The oracle is gxLobby.report() itself (values, not schedules): polling only waits for the
// value to exist. If collectPathInfo/gxPathFromStats returned nothing, the path checks fail;
// if the timing fields were never stamped, connectMs is null and those checks fail.
//
// Usage: node web-runtime/mp-report-test.mjs   (ports 8441/8442 by default)
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { statSync, createReadStream } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ENG = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEBMP = join(ENG, 'web-mp');
const PAGE_PORT = Number(process.env.PORT || 8441);
const BROKER_PORT = Number(process.env.BROKER_PORT || 8442);
const ORIGIN = `http://127.0.0.1:${PAGE_PORT}`;
const KEY = 'WXYZ-2345';
const t0 = Date.now();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, step = 250) {
  const end = Date.now() + ms;
  for (;;) {
    try { if (await fn()) return true; } catch {}
    if (Date.now() >= end) return false;
    await sleep(step);
  }
}

// Local signaling broker (the standalone one), so this needs no public broker and no internet.
const broker = spawn('node', ['web-mp/broker-server.mjs'], {
  cwd: ENG, env: { ...process.env, PORT: String(BROKER_PORT), HOST: '127.0.0.1' }, stdio: 'ignore',
});
if (!await until(async () => (await fetch(`http://127.0.0.1:${BROKER_PORT}/`)).ok, 15000)) {
  console.error('FAIL: broker did not start'); broker.kill('SIGKILL'); process.exit(1);
}

// Page holding the real transport scripts, with the broker list preset before signaling.js
// installs its defaults (public brokers would make this test depend on third-party uptime).
const PAGE = `<!doctype html><meta charset=utf-8><title>mp-report-test</title>
<script>window.gxNetConfig={iceServers:[{urls:'stun:stun.l.google.com:19302'}],mqttBrokers:['ws://127.0.0.1:${BROKER_PORT}/mqtt']};</script>
<script src="/mp/netbridge.js"></script><script src="/mp/signaling.js"></script><script src="/mp/lobby.js"></script>
<script>
var __buf=new ArrayBuffer(4096); window.HEAPU8=new Uint8Array(__buf); window.HEAP32=new Int32Array(__buf);
window.__ready=false;
(function b(){if(!window.gxLobby)return setTimeout(b,40); window.__ready=true;})();
</script>`;
const srv = createServer((q, s) => {
  const p = q.url.split('?')[0];
  if (p === '/') { s.writeHead(200, { 'Content-Type': 'text/html' }); s.end(PAGE); return; }
  if (p.startsWith('/mp/')) {
    const f = join(WEBMP, p.slice(4));
    try { const st = statSync(f); s.writeHead(200, { 'Content-Type': 'text/javascript', 'Content-Length': st.size }); createReadStream(f).pipe(s); }
    catch { s.writeHead(404).end(); }
    return;
  }
  s.writeHead(404).end();
}).listen(PAGE_PORT, '127.0.0.1');
if (!await until(async () => (await fetch(ORIGIN + '/')).ok, 15000)) {
  console.error('FAIL: page server did not start'); broker.kill('SIGKILL'); srv.close(); process.exit(1);
}

let browser;
for (const opts of [{}, { channel: 'chrome' }, { executablePath: '/usr/bin/google-chrome' }, { executablePath: '/usr/bin/chromium' }]) {
  try { browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...opts }); break; } catch {}
}
if (!browser) { console.error('FAIL: could not launch Chrome'); broker.kill('SIGKILL'); srv.close(); process.exit(1); }

const failures = [];
let nChecks = 0;
function check(ok, msg) {
  nChecks++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`);
  if (!ok) failures.push(msg);
}
const TYPES = new Set(['host', 'srflx', 'relay', 'prflx']);
const pathConsistent = (p) => !!p && TYPES.has(p.localType) && TYPES.has(p.remoteType) &&
  p.relayed === (p.localType === 'relay' || p.remoteType === 'relay');

async function open(label, consoleLines, pageErrors) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('console', (m) => consoleLines.push(m.text()));
  page.on('pageerror', (e) => pageErrors.push(`[${label}] ${e.message}`));
  await page.goto(ORIGIN + '/', { waitUntil: 'load', timeout: 30000 });
  await page.waitForFunction(() => window.__ready === true && window.gxMpReportText, null, { timeout: 15000 });
  return { ctx, page };
}

const aLines = [], bLines = [], pageErrors = [];
let A, B;
try {
  console.log('host A, invite-link joiner B (local broker, loopback path expected direct)');
  A = await open('A', aLines, pageErrors);
  const hostFp = await A.page.evaluate(async (k) => { await window.gxLobby.host(k); return window.gxLobby.myFp; }, KEY);
  check(/^[0-9A-F]{64}$/.test(String(hostFp).replace(/:/g, '')), 'host has a certificate fingerprint to pin in the invite (' + hostFp + ')');

  B = await open('B', bLines, pageErrors);
  await B.page.evaluate(async ([k, fp]) => { await window.gxLobby.join(k, { hfp: fp }); }, [KEY, hostFp]);

  const openPeers = (p) => p.evaluate(() =>
    [...window.gxLobby.peersBySig.values()].filter((e) => !e.pending && e.peer._open).length);
  check(await until(async () => (await B.page.evaluate(() => !!window.gxLobby.hostSig)) && (await openPeers(B.page)) >= 1, 30000),
    'joiner committed to the host (hostSig set, a channel open)');
  check(await until(async () => (await openPeers(A.page)) >= 1, 30000), 'host sees the joiner channel open');

  const getReport = (p) => p.evaluate(() => window.gxLobby.report());
  const withPath = async (p) => {
    let r = null;
    await until(async () => { r = await getReport(p); return r.peers.length >= 1 && r.peers[0].path; }, 15000);
    return r;
  };
  const repA = await withPath(A.page);
  const repB = await withPath(B.page);
  console.log('\n--- host report (as pasted) ---\n' + await A.page.evaluate(() => window.gxMpReportText()));
  console.log('\n--- joiner report (as pasted) ---\n' + await B.page.evaluate(() => window.gxMpReportText()));

  // Host side.
  check(repA.role === 'host', `host report role is host (${repA.role})`);
  check(Number.isFinite(repA.connectMs) && repA.connectMs > 0 && repA.connectMs < 30000,
    `host connect time is a positive measured value (${repA.connectMs} ms)`);
  check(repA.peers.length === 1 && repA.peers[0].open === true, 'host report lists the one open peer');
  check(pathConsistent(repA.peers[0].path), `host ICE path classified (${JSON.stringify(repA.peers[0].path)})`);
  check(!!repA.peers[0].path && repA.peers[0].path.relayed === false, 'loopback path needed no TURN relay on the host side');
  check(repA.peers[0].connectMs > 0, `host per-peer dial time measured (${repA.peers[0].connectMs} ms)`);
  check(repA.turn === 'no TURN server configured', `turn label reads this page's config, not a constant (${repA.turn})`);
  check(repA.broker === 'custom', `non-default broker URL labelled custom (${repA.broker})`);
  check(!('room' in repA) && !('room' in repB), 'report() omits room key');
  check(!aLines.some((t) => t.includes(KEY)) && !bLines.some((t) => t.includes(KEY)), 'no console line on either side contains the room key');
  check(![...aLines, ...bLines].some((t) => t.includes(`:${BROKER_PORT}`)), 'no console line contains the address of a private broker');
  check(aLines.some((t) => t.includes('[lobby] Room (room key) created')), 'the host status line is still logged, without the key');
  const hostPasted = await A.page.evaluate(async () => window.gxMpReportText());
  check(hostPasted.includes('peer 1:'), 'host formatted report labels peer as peer 1');
  const brokerCheck = await A.page.evaluate(() => ({
    pub: window.gxBrokerLabel('wss://broker.hivemq.com:8884/mqtt'),
    priv: window.gxBrokerLabel('wss://mqtt.my-private-home.example/ws'),
  }));
  check(brokerCheck.pub === 'broker.hivemq.com' && brokerCheck.priv === 'custom',
    `gxBrokerLabel keeps default brokers and masks private domains (${JSON.stringify(brokerCheck)})`);

  // Joiner side: the invite-link facts issue #38 is about.
  check(repB.role === 'join' && repB.verifiedBy === 'link', `joiner verified by the invite link (${repB.verifiedBy})`);
  check(Number.isFinite(repB.connectMs) && repB.connectMs > 0 && repB.connectMs < 30000,
    `joiner connect time is a positive measured value (${repB.connectMs} ms)`);
  check(repB.peers.length === 1 && repB.peers[0].open === true && repB.peers[0].vip === '10.77.0.1',
    `joiner report lists the host peer 10.77.0.1 (${JSON.stringify(repB.peers.map((p) => p.vip))})`);
  check(pathConsistent(repB.peers[0].path), `joiner ICE path classified (${JSON.stringify(repB.peers[0].path)})`);
  check(!!repB.peers[0].path && repB.peers[0].path.relayed === false, 'loopback path needed no TURN relay on the joiner side');
  check(!!repB.peers[0].path && !('address' in repB.peers[0].path) && !('ip' in repB.peers[0].path) && !('port' in repB.peers[0].path),
    'path object carries candidate types only, no address fields to leak');
  check(bLines.some((t) => t.includes('[mp-report] connected')), 'joiner console emitted the [mp-report] line at connect');
  check(aLines.some((t) => t.includes('[mp-report] host connected')), 'host console emitted the [mp-report] line at connect');

  // Both sides must agree on the host code, and the paste-ready text must be safe to post.
  check(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(repB.hostCode || '') && repA.hostCode === repB.hostCode,
    `both sides report the same host code (${repA.hostCode} / ${repB.hostCode})`);
  const pasted = await B.page.evaluate(async () => window.gxMpReportText());
  check(pasted.includes('connect time:') && pasted.includes('direct (no TURN relay)') && pasted.includes(repB.hostCode),
    'formatted report states connect time, direct path and host code');
  check(!pasted.includes('127.0.0.1') && !/(?<![\d.])\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?![\d.])/.test(pasted.replace(/10\.77\.0\.\d+/g, '')),
    'formatted report contains no IP address past the virtual vips');
  check(!/([0-9A-Fa-f]{2}:){8,}/.test(pasted) && !pasted.includes(hostFp.replace(/:/g, '')),
    'formatted report contains no certificate fingerprint');

  // The relayed branch cannot occur on loopback, so classify spec-shaped stat objects through the
  // same exported classifier the live path uses: a relay candidate on either end reads relayed,
  // srflx/srflx (STUN only) reads direct. The live loopback checks above cover the real getStats.
  const synth = await B.page.evaluate(() => {
    const mk = (lt, rt) => window.gxPathFromStats([
      { type: 'candidate-pair', id: 'p', localCandidateId: 'lc', remoteCandidateId: 'rc', nominated: true, state: 'succeeded' },
      { type: 'local-candidate', id: 'lc', candidateType: lt, protocol: 'udp', relayProtocol: lt === 'relay' ? 'udp' : undefined },
      { type: 'remote-candidate', id: 'rc', candidateType: rt, protocol: 'udp' },
    ]);
    return { relay: mk('relay', 'srflx'), direct: mk('srflx', 'srflx') };
  });
  check(synth.relay && synth.relay.relayed === true && synth.relay.localType === 'relay' &&
    synth.direct && synth.direct.relayed === false,
    `classifier reads a TURN relay end as relayed and STUN-only as direct (${JSON.stringify(synth)})`);

  check(pageErrors.length === 0, `no pageerror in either context${pageErrors.length ? ': ' + pageErrors.join(' | ') : ''}`);
} finally {
  if (A) await A.ctx.close().catch(() => {});
  if (B) await B.ctx.close().catch(() => {});
  await browser.close().catch(() => {});
  srv.close();
  broker.kill('SIGKILL');
}

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: mp-report — ${nChecks} checks, ${failures.length} failing, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (failures.length) failures.forEach((f) => console.log(`  - ${f}`));
process.exit(failures.length ? 1 : 0);
