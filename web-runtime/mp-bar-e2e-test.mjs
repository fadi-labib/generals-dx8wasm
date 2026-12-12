// SPDX-License-Identifier: GPL-3.0-or-later
// The multiplayer BAR, driven the way a player drives it: real clicks and typing on #mptoggle,
// #mpname, #mpkey, #mphost, #mpjoin and #mpcopy, with the visible status text as the oracle.
//
// mp-trust-test.mjs proves the transport/security rules by calling gxLobby directly. That cannot
// notice a broken button handler, a link parameter the bar forgets to forward, or a status line
// that claims more than the lobby verified. This test closes that gap. gxLobby/gxNet are used
// ONLY as read-only oracles (what the lobby really committed to), never to act.
//
// Each scenario runs in fresh browser contexts (own certificate, own storage):
//   a. Host   - type "Alice", click Host: status says hosting, and AT THAT MOMENT the lobby already
//               has its host code and Copy invite is shown; #mpinfo shows a host code of the
//               form XXXXX-XXXXX equal to gxLobby.hostCode; Copy invite puts a URL on
//               the clipboard carrying room, hfp and hn=Alice.
//   b. Invite - a joiner opens that URL: key box pre-filled, status promises verification; after
//               Join: vip assigned, hostVerifiedBy 'link', status "Connected to Alice ... verified
//               by the invite link", and the host's names include Bob. The FINAL visible state (after
//               the mesh formed and the peer count appeared) still says verified by the invite link.
//   c. Code   - bare URL, "<room> <host code>" typed in lower case into the one box: 'code'.
//   d. Key    - only the room key: joins, status says NOT verified and shows the real host code.
//   e. Wrong  - room key + wrong code: no vip, UI never claims to be connected, and the status says
//               no host matches that code (a host answered), #mpinfo flags it. Plus a room nobody
//               hosts: after ~15 s the status says no host answered (a different message).
//   f. Empty  - empty box + Join: the hint, and no signaling session was started.
// Plus: no pageerror in any context.
//
// Transport only (HEAPU8 stubbed like mp-trust-test.mjs): no engine boot, so it is fast.
//
// Usage: node web-runtime/mp-bar-e2e-test.mjs      (PORT defaults to 8401)
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENG = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8401);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const JOIN_TIMEOUT = Number(process.env.JOIN_TIMEOUT || 60000);
const t0 = Date.now();

const srv = spawn('node', ['scripts/serve-game.mjs'], {
  cwd: ENG, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore',
});
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch {} });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Poll on state, never a fixed sleep as the oracle.
async function until(fn, ms, step = 250) {
  const end = Date.now() + ms;
  for (;;) {
    try { if (await fn()) return true; } catch {}
    if (Date.now() >= end) return false;
    await sleep(step);
  }
}
// Wait for the dev server to answer.
if (!await until(async () => (await fetch(ORIGIN + '/')).ok, 20000)) { console.error('FAIL: server did not start'); process.exit(1); }

const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
let browser;
for (const opts of [{}, { channel: 'chrome' }, { executablePath: '/usr/bin/google-chrome' }]) {
  try { browser = await chromium.launch({ headless: true, args, ...opts }); break; } catch {}
}
if (!browser) { console.error('FAIL: could not launch Chrome'); process.exit(1); }

const failures = [];
let nChecks = 0;
function check(ok, msg) {
  nChecks++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`);
  if (!ok) failures.push(msg);
}
const pageErrors = [];
const contexts = [];

async function open(url, label) {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 480 } });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
  contexts.push(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(`[${label}] ${e.message}`));
  await page.addInitScript(() => {
    if (typeof window.HEAPU8 === 'undefined') window.HEAPU8 = new Uint8Array(64);
    // Record every text #mpstat ever shows (history is only a supplement: the assertions about the
    // verification state read the FINAL visible #mpinfo/#mpstat). It also snapshots what the lobby
    // and the bar looked like at the moment the status first says "hosting". Read-only witness.
    window.__stats = [];
    window.__atHosting = null;
    document.addEventListener('DOMContentLoaded', () => {
      const el = document.getElementById('mpstat');
      new MutationObserver(() => {
        window.__stats.push(el.textContent);
        if (!window.__atHosting && /^hosting /.test(el.textContent))
          window.__atHosting = { code: window.gxLobby.hostCode, copyHidden: document.getElementById('mpcopy').hidden };
      }).observe(el, { childList: true, characterData: true, subtree: true });
    });
  });
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page.waitForFunction(() => window.gxNet && window.gxLobby && window.gxGenRoomKey && document.getElementById('mphost').onclick,
    null, { timeout: 30000 });
  return page;
}
// Expand the bar the way a player does: click the "MP" toggle (only if it is collapsed).
async function expandBar(page) {
  if (await page.evaluate(() => document.getElementById('mpbar').classList.contains('collapsed'))) await page.click('#mptoggle');
  await page.waitForSelector('#mpkey', { state: 'visible', timeout: 5000 });
}
const stat = (p) => p.evaluate(() => document.getElementById('mpstat').textContent);
const info = (p) => p.evaluate(() => document.getElementById('mpinfo').textContent);
const vip = (p) => p.evaluate(() => window.gxNet.myVip >>> 0);
const infoCls = (p) => p.evaluate(() => document.getElementById('mpinfo').className);
const infoBg = (p) => p.evaluate(() => getComputedStyle(document.getElementById('mpinfo')).backgroundColor);
const hasPeers = (p) => p.evaluate(() => document.getElementById('mpbar').classList.contains('peers'));
const seen = (p) => p.evaluate(() => window.__stats.slice());
// True once the status line has shown text matching `re` (now or earlier); returns via polling.
const statMatches = (p, re) => until(async () => (await seen(p)).some((t) => re.test(t)) || re.test(await stat(p)), JOIN_TIMEOUT);
const statSeen = async (p, re) => (await seen(p)).find((t) => re.test(t)) || '';

// ---- a. host ----
console.log('a. host: type a name, click Host');
const host = await open(ORIGIN + '/', 'host');
check(await host.evaluate(() => document.getElementById('mpbar').classList.contains('collapsed')), 'the bar starts collapsed');
await host.click('#mptoggle');
check(await host.isVisible('#mpkey'), 'the "MP" toggle expands the bar');
check(!(await host.isVisible('#mpcopy')), 'Copy invite is hidden before hosting');
await host.fill('#mpname', 'Alice');
await host.click('#mphost');
check(await statMatches(host, /^hosting [A-Z2-9]{4}-[A-Z2-9]{4}/), `status shows hosting (${await stat(host)})`);
const atHosting = await host.evaluate(() => window.__atHosting);
check(!!atHosting && /^[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(atHosting.code || ''), `when the status first says hosting, the host code is already there (${atHosting && atHosting.code})`);
check(!!atHosting && atHosting.copyHidden === false, 'and Copy invite is already shown at that moment');
const room = await host.evaluate(() => window.gxLobby.key);
await until(() => host.evaluate(() => !!window.gxLobby.hostCode), 15000);
const hostCode = await host.evaluate(() => window.gxLobby.hostCode);
check(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(hostCode || ''), `the lobby's host code has the XXXXX-XXXXX form (${hostCode})`);
check(await until(async () => (await info(host)).includes(`host code ${hostCode}`), 10000), `#mpinfo shows the lobby's host code (${await info(host)})`);
check((await info(host)).includes('Alice'), '#mpinfo shows the host name');
check(await host.evaluate(() => document.getElementById('mpkey').value) === room, 'the key box holds the generated room key');
check(await host.isVisible('#mpcopy'), 'Copy invite is visible once hosting');
await host.click('#mpcopy');
check(await statMatches(host, /invite copied/), 'clicking Copy invite reports "invite copied"');
const invite = await host.evaluate(() => navigator.clipboard.readText());
const iu = new URL(invite);
check(iu.origin === ORIGIN && iu.searchParams.get('room') === room, `clipboard holds an invite URL for the room (${invite})`);
check(/^[0-9A-Fa-f]{64}$/.test(iu.searchParams.get('hfp') || ''), 'the invite carries the host fingerprint (hfp)');
check(iu.searchParams.get('hn') === 'Alice', 'the invite carries hn=Alice');

// ---- b. joiner via the invite link ----
console.log('\nb. joiner opens the invite link');
const bob = await open(invite, 'bob');
check(!(await bob.evaluate(() => document.getElementById('mpbar').classList.contains('collapsed'))), 'an invite link opens the bar by itself');
const prefill = await bob.evaluate(() => document.getElementById('mpkey').value);
check(prefill.startsWith(room + ' ') && prefill.split(' ')[1] === hostCode, `the key box is pre-filled with room + host code (${prefill})`);
check(/will be verified/.test(await stat(bob)) && (await stat(bob)).includes('Alice'), `status promises verification and names the host (${await stat(bob)})`);
await bob.fill('#mpname', 'Bob');
await bob.click('#mpjoin');
check(await statMatches(bob, /^Connected to Alice/), `status says connected to Alice (${await statSeen(bob, /^Connected to/)})`);
check((await vip(bob)) !== 0, 'the joiner got a vip');
check(await bob.evaluate(() => window.gxLobby.hostVerifiedBy) === 'link', "hostVerifiedBy === 'link'");
check(/verified by the invite link/.test(await statSeen(bob, /^Connected to/)), 'visible status says "verified by the invite link"');
check(await until(() => host.evaluate(() => [...window.gxLobby.names.values()].includes('Bob')), 15000), "the host's names include Bob");
// FINAL visible state: wait until the bar shows the peer count, then read what is on screen NOW.
check(await until(() => hasPeers(bob), 30000) && await until(async () => /peers [1-9]/.test(await info(bob)), 15000), `the peer count appears (${await info(bob)})`);
const bInfo = await info(bob);
check(/connected to Alice/.test(bInfo) && bInfo.includes(hostCode) && /verified by invite link/.test(bInfo) && !/NOT verified/.test(bInfo),
  `final #mpinfo still says who, the code and "verified by invite link" (${bInfo})`);
check((await infoCls(bob)) === 'mpok', 'final #mpinfo is styled as verified (mpok)');
check(/^Connected to Alice.*verified by the invite link/.test(await stat(bob)), `final #mpstat still carries the connected/verified line (${await stat(bob)})`);
check(await until(async () => /peers [1-9]/.test(await info(host)), 15000) && (await info(host)).includes(`host code ${hostCode}`), `host's #mpinfo keeps its code beside the peer count (${await info(host)})`);

// ---- c. second joiner: room key + host code, lower case, one box ----
console.log('\nc. bare URL, "<room> <host code>" typed in lower case');
const carol = await open(ORIGIN + '/', 'carol');
await expandBar(carol);
await carol.fill('#mpname', 'Carol');
await carol.click('#mpkey');
await carol.keyboard.type(`${room} ${hostCode}`.toLowerCase());
await carol.click('#mpjoin');
check(await statMatches(carol, /^Connected to Alice/), `status says connected (${await statSeen(carol, /^Connected to/)})`);
check((await vip(carol)) !== 0, 'joined (vip assigned)');
check(await carol.evaluate(() => window.gxLobby.hostVerifiedBy) === 'code', "hostVerifiedBy === 'code'");
check(/verified by the host code/.test(await statSeen(carol, /^Connected to/)), 'visible status says "verified by the host code"');
check(await until(async () => /peers [1-9]/.test(await info(carol)), 30000) && /verified by host code/.test(await info(carol)) && !/NOT verified/.test(await info(carol)),
  `final #mpinfo says "verified by host code" (${await info(carol)})`);

// ---- d. third joiner: only the room key ----
console.log('\nd. only the room key');
const dave = await open(ORIGIN + '/', 'dave');
await expandBar(dave);
await dave.fill('#mpkey', room);
await dave.click('#mpjoin');
check(await statMatches(dave, /^Connected to /), `joined (${await statSeen(dave, /^Connected to/)})`);
check((await vip(dave)) !== 0, 'vip assigned');
check(await dave.evaluate(() => window.gxLobby.hostVerifiedBy) === null, 'hostVerifiedBy is null');
const dStat = await statSeen(dave, /^Connected to/);
check(/NOT verified/.test(dStat), 'status contains "NOT verified"');
check(dStat.includes(hostCode), `status shows the real host code (${hostCode})`);
// FINAL visible state, after the peer count has appeared: the warning must still be on screen.
check(await until(async () => /peers [1-9]/.test(await info(dave)), 30000), `the peer count appears in #mpinfo (${await info(dave)})`);
const dInfo = await info(dave);
check(/NOT verified: compare this code with the host/.test(dInfo) && dInfo.includes(hostCode) && /connected to Alice/.test(dInfo),
  `final #mpinfo still says NOT verified, with the code and what to do (${dInfo})`);
check((await infoCls(dave)) === 'mpwarn', 'final #mpinfo carries the mpwarn style');
check((await infoBg(dave)) !== (await infoBg(bob)) && (await infoBg(dave)) !== 'rgba(0, 0, 0, 0)', `the unverified state looks different from the verified one (${await infoBg(dave)} vs ${await infoBg(bob)})`);

// ---- e. wrong host code ----
console.log('\ne. room key + WRONG host code (waits ~12 s), then a room nobody hosts (~15 s)');
const wrong = hostCode.replace(/^./, (ch) => (ch === 'A' ? 'B' : 'A'));
const eve = await open(ORIGIN + '/', 'eve');
await expandBar(eve);
await eve.fill('#mpkey', `${room} ${wrong}`);
await eve.click('#mpjoin');
check(await until(async () => /^Connecting to room|^joining /.test(await stat(eve)), 5000), `the join started (${await stat(eve)})`);
let claimed = false;
for (const end = Date.now() + 12000; Date.now() < end;) {
  if (/^Connected to/.test(await stat(eve)) || (await vip(eve)) !== 0) claimed = true;
  await sleep(500);
}
check((await vip(eve)) === 0, 'no vip: it connected to no host');
check(!claimed && !(await eve.evaluate(() => window.gxLobby.hostSig)), 'the UI never claimed to be connected');
check(!/Connected to/.test(await stat(eve)) && !/verified by/.test(await stat(eve)), `final status makes no connected/verified claim (${await stat(eve)})`);
// A host in the room answered (the real one) but did not match: say so instead of "Connecting..." forever.
check(await until(async () => (await stat(eve)).startsWith(`No host in room ${room} matches host code ${wrong}`), 10000),
  `status says no host matches the typed code (${await stat(eve)})`);
check(/Check the code with the host, or join with the room key only/.test(await stat(eve)), 'and tells the player what to do');
check(await eve.evaluate(() => window.gxLobby.joinProblem) === 'mismatch', "joinProblem === 'mismatch' (a host answered but did not match)");
check((await infoCls(eve)) === 'mpbad' && /no host matches code/.test(await info(eve)), `#mpinfo flags it (${await info(eve)})`);
check(!(await eve.evaluate(() => !!window.gxLobby.hostSig)) && (await vip(eve)) === 0 && !(await hasPeers(eve)), 'still never connected (the check was not weakened)');
// Different failure: nobody hosts this room at all. Distinguishable from a mismatch, reported after ~15 s.
const ghost = await open(ORIGIN + '/', 'ghost');
await expandBar(ghost);
await ghost.fill('#mpkey', `ZZZZ-ZZZZ ${hostCode}`);
await ghost.click('#mpjoin');
check(await until(async () => /^No host has answered in room ZZZZ-ZZZZ/.test(await stat(ghost)), 25000), `a room nobody hosts: status says no host answered (${await stat(ghost)})`);
check(await ghost.evaluate(() => window.gxLobby.joinProblem) === 'silent', "joinProblem === 'silent' (different from a mismatch)");
check(!/matches host code/.test(await stat(ghost)), 'and it does not claim a mismatch');

// ---- f. empty box ----
console.log('\nf. empty box + Join');
const fay = await open(ORIGIN + '/', 'fay');
await expandBar(fay);
await fay.fill('#mpkey', '');
await fay.click('#mpjoin');
check(/enter a room key/.test(await stat(fay)), `the hint is shown (${await stat(fay)})`);
await sleep(1000);
check(!(await fay.evaluate(() => !!window.gxLobby.sig)) && (await vip(fay)) === 0, 'no signaling session was started and there is no vip');
check(await fay.evaluate(() => location.search) === '', 'the address bar was not stamped with a room');

// ---- no page errors ----
console.log('\nall contexts');
check(pageErrors.length === 0, `no pageerror in any context${pageErrors.length ? ': ' + pageErrors.join(' | ') : ''}`);

for (const c of contexts) await c.close().catch(() => {});
await browser.close();
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: mp-bar-e2e — ${nChecks} checks, ${failures.length} failing, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (failures.length) failures.forEach((f) => console.log(`  - ${f}`));
process.exit(failures.length ? 1 : 0);
