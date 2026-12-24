// SPDX-License-Identifier: GPL-3.0-or-later
// Two pages running different builds must not start a match together: the simulation is lockstep, so
// they desync, and the engine cannot tell (its exeCRC holds only the version number on wasm).
//
//   a. same build      - joins (so the refusals below are not just everything being broken)
//   b. other build     - no address, no slot, not introduced to the others; the joiner is told to
//                        reload (status and the red #mpinfo line), the host sees why
//   c. old page        - a join without a build id is not dialled, and the host is told
//   d. old host        - an assign without a build id is refused by the joiner
//   e. after a reload  - the refused tab joins once it runs the host's build
//   f. dev             - two pages without a stamp join each other
//
// Joins go through the real buttons. Transport only (HEAPU8 stubbed like mp-trust-test.mjs).
// Usage: node web-runtime/mp-version-test.mjs      (PORT defaults to 8402)
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENG = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8402);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const JOIN_TIMEOUT = Number(process.env.JOIN_TIMEOUT || 60000);
const NEW = { game: 'aaaaaaa', engine: 'bbbbbbb', sdk: 'ccccccc', date: '2026-12-30' };
const OLD = { ...NEW, engine: '0000000', date: '2026-12-22' };

const srv = spawn('node', ['scripts/serve-game.mjs'], { cwd: ENG, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch {} });
async function until(fn, ms, step = 250) {
  const end = Date.now() + ms;
  for (;;) {
    try { if (await fn()) return true; } catch {}
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, step));
  }
}
if (!await until(async () => (await fetch(ORIGIN + '/')).ok, 20000)) { console.error('FAIL: server did not start'); process.exit(1); }

const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
let browser;
for (const opts of [{}, { channel: 'chrome' }, { executablePath: '/usr/bin/google-chrome' }]) {
  try { browser = await chromium.launch({ headless: true, args, ...opts }); break; } catch {}
}
if (!browser) { console.error('FAIL: could not launch Chrome'); process.exit(1); }

const failures = [];
function check(ok, msg) { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); }

async function ready(page, build) {
  await page.waitForFunction(() => window.gxNet && window.gxLobby && document.getElementById('mphost').onclick, null, { timeout: 30000 });
  await page.evaluate((b) => { window.__gxBuild = b; document.getElementById('mpbar').classList.remove('collapsed'); }, build);
}
async function open(build) {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 480 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push('pageerror: ' + e.message));
  await page.addInitScript(() => {
    if (typeof window.HEAPU8 === 'undefined') window.HEAPU8 = new Uint8Array(64);
    window.__stats = [];
    document.addEventListener('DOMContentLoaded', () => new MutationObserver((l) => l.forEach((m) => m.addedNodes.forEach((n) => window.__stats.push(n.textContent))))
      .observe(document.getElementById('mpstat'), { childList: true }));
  });
  await page.goto(ORIGIN + '/', { waitUntil: 'load', timeout: 30000 });
  await ready(page, build);
  return page;
}
async function host(build) {
  const page = await open(build);
  await page.click('#mphost');
  await until(() => page.evaluate(() => /^hosting /.test(document.getElementById('mpstat').textContent)), 30000);
  const invite = await page.evaluate(() => window.gxLobby.key + ' ' + window.gxLobby.hostCode);
  return { page, invite };
}
async function clickJoin(page, invite, name) {
  await page.fill('#mpname', name); await page.fill('#mpkey', invite); await page.click('#mpjoin');
}
const state = (p) => p.evaluate(() => ({ vip: window.gxNet.myVip >>> 0, peers: window.gxNet.peers.size, host: window.gxLobby.hostSig,
  problem: window.gxLobby.joinProblem, stat: document.getElementById('mpstat').textContent,
  info: document.getElementById('mpinfo').textContent, cls: document.getElementById('mpinfo').className, stats: window.__stats }));

const H = await host(NEW);

console.log('a. same build');
const A = await open(NEW);
await clickJoin(A, H.invite, 'Alice');
if (!await until(async () => (await state(A)).vip !== 0, JOIN_TIMEOUT)) {
  console.error('FAIL: two pages of the same build did not connect (signaling may be down; check before calling it a bug)');
  await browser.close(); process.exit(1);
}
check(true, 'the joiner is connected');

console.log('b. other build');
const B = await open(OLD);
await clickJoin(B, H.invite, 'Bob');
check(await until(async () => (await state(B)).problem === 'version', JOIN_TIMEOUT), 'the joiner knows the versions differ');
await new Promise((r) => setTimeout(r, 7000));     // past the linger and two would-be re-announces
let b = await state(B), h = await state(H.page);
check(b.vip === 0 && b.host === null, 'it got no address and committed to no host');
check(/different versions/.test(b.stat) && /Reload this page/.test(b.stat), `it says what to do (${b.stat})`);
check(/reload this page/.test(b.info) && b.cls === 'mpbad', `the lasting line says so too (${b.info})`);
check(h.peers === 1, `the host still has one player (${h.peers})`);
check(h.stats.filter((t) => /Bob runs a different version/.test(t)).length === 1, 'the host was told once, by name');
check((await state(A)).peers === 1, 'the other player was not introduced to it');
check(await H.page.evaluate(() => [...window.gxLobby.peersBySig.values()].every((e) => !e.pending)), 'the host dropped the channel');

console.log('c. a page from before the check');
const C = await open(NEW);
await C.evaluate(() => { const L = window.gxLobby, f = L._announce.bind(L); L._announce = (m) => { const o = { ...m }; delete o.build; f(o); }; });
await clickJoin(C, H.invite, 'Carol');
check(await until(async () => (await state(H.page)).stats.some((t) => /Carol has an old version/.test(t)), 30000), 'the host is told that Carol must reload');
await new Promise((r) => setTimeout(r, 4000));
check((await state(C)).vip === 0 && (await state(H.page)).peers === 1, 'and Carol is not connected');

console.log('e. the refused tab after a reload');
await B.reload({ waitUntil: 'load' });
await ready(B, NEW);
await clickJoin(B, H.invite, 'Bob');
check(await until(async () => (await state(B)).vip !== 0, JOIN_TIMEOUT), 'joins with the new build');
check((await state(B)).problem === null, 'and the warning is gone');

console.log('d. a host from before the check');
const H2 = await host(NEW);
await H2.page.evaluate(() => { const L = window.gxLobby, f = L._sendCtl.bind(L); L._sendCtl = (s, m) => { const o = { ...m }; delete o.build; f(s, o); }; });
const D = await open(NEW);
await clickJoin(D, H2.invite, 'Dave');
check(await until(async () => (await state(D)).problem === 'version', JOIN_TIMEOUT), 'the joiner refuses it');
check((await state(D)).vip === 0, 'and takes no address');

console.log('f. two dev pages');
const H3 = await host(null), F = await open(null);
await clickJoin(F, H3.invite, 'Fay');
check(await until(async () => (await state(F)).vip !== 0, JOIN_TIMEOUT), 'join each other');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: mp-version — ${failures.length} failing check(s)`);
failures.forEach((f) => console.log('  - ' + f));
await browser.close();
process.exit(failures.length ? 1 : 0);
