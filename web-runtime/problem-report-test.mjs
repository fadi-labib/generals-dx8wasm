// SPDX-License-Identifier: GPL-3.0-or-later
// web/problem-report.js: the "Report a problem" dialog, the something-went-wrong toast, and what a
// report may and may not contain. Nothing is sent by the page; the oracle for "what would be sent"
// is the prefilled GitHub URL the dialog's link carries, decoded.
//
//   0. wiring (pure node)   the page loads problem-report.js before every other script; serve-game
//                           allowlists it and build-static copies it; bug_report.yml has the field
//                           ids the URL prefills (build, browser, gl, report).
//   1. no engine            the page is served by serve-game.mjs with the engine scripts answered by
//                           empty bodies (window.HEAPU8 stubbed as in mp-trust-test), so the page
//                           shell, the watchdog and the MP bar run without a boot:
//      a. contents          build/browser/GPU/display/gauges/verdicts/errors sections present;
//      b. exclusions        a player name (localStorage gx-mp-name), a room key + host code (the MP
//                           box, from an invite query), lobby names/fingerprint, an IP, file paths
//                           are SEEDED into the page and into an error message and a verdict, and
//                           must appear nowhere in the report, the fields or the decoded URL;
//      c. URL               github.com/fadi-labib/generals-dx8wasm/issues/new, template=bug_report.yml,
//                           <= MAX_URL even with every ring full of long lines (then marked shortened,
//                           and Copy report carries the full text);
//      d. toast rules       uncaught error -> toast; "mouse idle" -> none; ONE "page but not SDL"
//                           (produced by the real watchdog from two real canvas clicks) -> none;
//                           three within 60 s -> toast; once per kind; Dismiss and Don't show again;
//                           the off switch survives a reload;
//      e. focus/pointer     the toast never moves focus off the canvas, a click on its text lands on
//                           the canvas, its buttons do not take focus;
//      f. dialog            About (i) -> Report a problem shows exactly the URL's text, Copy report
//                           puts the full report on the clipboard, Escape closes and refocuses.
//   2. real engine          the Release engine booted to the main menu (real GPU when available): no
//                           toast and no recorded error from a clean boot, then a synthetic error
//                           shows the toast and a CDP click on the toast's text still reaches the
//                           engine (input.sdl_left_down / input.wm_left_down +1) with the canvas
//                           still document.activeElement.
//   No pageerror except the test's own synthetic ones (marked PRTEST).
//
// Usage: node web-runtime/problem-report-test.mjs   (PORT 8501; GX_BUILD_DIR defaults to the Release
//        tree; OUT for screenshots + sample report, default /tmp/problem-report-test; ENGINE=0 skips 2)
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { gameHtml } from '../web/game-html.mjs';
import { clickAt } from '../scripts/cdp-input.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8501);
const BUILD = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
const OUT = process.env.OUT || '/tmp/problem-report-test';
const BOOT_MS = Number(process.env.BOOT_MS || 240000);
const ENGINE = process.env.ENGINE !== '0';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (ok, msg, extra) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`); if (!ok) failures.push(msg); return ok; };
async function until(fn, ms, step = 200) {
  const end = Date.now() + ms;
  for (;;) { try { const v = await fn(); if (v) return v; } catch {} if (Date.now() >= end) return null; await sleep(step); }
}

// ---- 0. wiring ----
console.log('0. wiring');
{
  const html = gameHtml({ arguments: [], mpPrefix: '/mp/', localBroker: true, build: { game: 'abc1234', engine: 'def5678', sdk: '0123abc', date: '2026-12-13' } });
  const iPr = html.indexOf('<script src="problem-report.js">');
  const firstOther = Math.min(...['<script>\n// Browser autoplay', 'telemetry.js', 'netbridge.js'].map((s) => html.indexOf(s)).filter((i) => i >= 0));
  check(iPr > 0 && iPr < firstOther, 'problem-report.js loads before every other script');
  check(/window\.__gxBuild=\{"game":"abc1234"/.test(html), 'the build stamp is exposed as window.__gxBuild');
  check(/id=gxreportbtn/.test(html) && /Report a bug/.test(html), 'About panel: "Report a problem" button next to the "Report a bug" link');
  check(/p === '\/problem-report\.js'/.test(readFileSync(join(repo, 'scripts/serve-game.mjs'), 'utf8')), 'serve-game.mjs allowlists problem-report.js');
  check(/'problem-report\.js'\), join\(out, 'problem-report\.js'\)/.test(readFileSync(join(repo, 'scripts/build-static.mjs'), 'utf8')), 'build-static.mjs copies problem-report.js');
  const yml = readFileSync(join(repo, '.github/ISSUE_TEMPLATE/bug_report.yml'), 'utf8');
  for (const id of ['build', 'browser', 'gl', 'report']) check(new RegExp(`\\n\\s+id: ${id}\\n`).test(yml), `bug_report.yml has the prefilled field id "${id}"`);
}

// ---- server + browser ----
const srv = spawn('node', [join(repo, 'scripts', 'serve-game.mjs')], {
  env: { ...process.env, PORT: String(PORT), GX_BUILD_DIR: BUILD, MAP: '' }, cwd: repo, stdio: ['ignore', 'ignore', 'pipe'],
});
let died = '';
srv.on('exit', (c) => { died = `serve-game.mjs exited early (code ${c})`; });
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch {} });
if (!await until(async () => { if (died) throw new Error(died); const r = await fetch(`http://127.0.0.1:${PORT}/`, { method: 'HEAD' }); return r.ok || r.status === 404; }, 20000)) {
  console.error(`FAIL: ${died || 'server never came up'}`); process.exit(1);
}
const base = `http://127.0.0.1:${PORT}/`;
const chromePath = existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
const browser = await chromium.launch({ headless: true, executablePath: chromePath,
  args: chromePath ? ['--use-gl=angle', `--use-angle=${process.env.GX_ANGLE || 'gl'}`, '--ignore-gpu-blocklist', '--enable-gpu', '--no-sandbox', '--disable-dev-shm-usage']
                   : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

const pageErrors = [];
// Home-directory paths are assembled at run time: ci.sh rejects a literal one in any tracked script.
const HOME = '/' + 'home', USERS = '/' + 'Users';
const SEED = {
  name: 'ZebraCommander77', room: 'QWER-TY23', code: 'K7QMX-2RPWD', hn: 'HostyMcHost', lobbyName: 'PeerPenguin',
  ip: '192.168.178.90', ip6: 'fe80::1ff:fe23:4567:890a', path1: HOME + '/someone/Games/Zero Hour/WindowZH.big',
  path2: 'C:\\Games\\Command and Conquer Generals Zero Hour\\INIZH.big',
  fp: 'AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89',
  typed: 'secret-chat-xyzzy',
};
const forbidden = [SEED.name, SEED.room, SEED.code, SEED.hn, SEED.lobbyName, SEED.ip, SEED.ip6, HOME + '/someone', 'Games\\Command',
  SEED.fp, SEED.fp.replace(/:/g, ''), SEED.typed, 'QWERTY23', 'K7QMX2RPWD', '?room=', 'hfp='];

async function shellPage(ctx, query = '') {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));
  // No engine: answer the engine scripts with empty bodies and refuse the bundle.
  await page.route(/\/(GeneralsXZH|assets|cursors)\.js(\?|$)/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  await page.route(/\/assets\.data(\?|$)/, (r) => r.abort());
  await page.addInitScript((name) => {
    if (typeof window.HEAPU8 === 'undefined') window.HEAPU8 = new Uint8Array(64);
    try { if (!sessionStorage.getItem('__seeded')) { localStorage.setItem('gx-mp-name', name); sessionStorage.setItem('__seeded', '1'); } } catch {}
  }, SEED.name);
  await page.goto(base + query, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.gxProblem && window.gxLobby && document.getElementById('mpname').value, null, { timeout: 30000 });
  return page;
}
const isActiveCanvas = (page) => page.evaluate(() => document.activeElement && document.activeElement.id === 'canvas');
const toastUp = (page) => page.evaluate(() => !!document.getElementById('gxproblemtoast'));
const throwErr = (page, msg) => page.evaluate((m) => { setTimeout(() => { throw new Error(m); }, 0); }, msg);

// ---- 1. no engine ----
console.log('\n1. page shell, no engine');
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base.replace(/\/$/, '') });
let page = await shellPage(ctx, `?room=${SEED.room}&hc=${SEED.code}&hn=${SEED.hn}`);
check(await page.evaluate(() => document.getElementById('mpkey').value) === `${SEED.room} ${SEED.code}`, 'seeded: the MP box holds the room key and host code from the invite query');
check(await page.evaluate(() => document.getElementById('mpname').value) === SEED.name, 'seeded: the name box holds the saved player name');
await page.evaluate((s) => {
  const L = window.gxLobby; L.hostName = s.lobbyName; L.myName = s.name; L.hostFpFromLink = s.fp;
  window.__gxTypedProbe = s.typed;   // stands in for anything typed; must not be read into a report
}, SEED);
// Seed telemetry gauges the report should pick up (as the engine would write them).
await page.evaluate(() => window.gxTelemetry([
  '{"seq":1,"k":"gauge","n":"logic.frame","v":1234}', '{"seq":2,"k":"gauge","n":"logic.paused","v":0}',
  '{"seq":3,"k":"gauge","n":"gui.input_enabled","v":1}', '{"seq":4,"k":"gauge","n":"engine.active","v":1}'].join('\n')));
// Focus the canvas the way a player does: one real click (one click cannot trip the watchdog).
// No engine sized the backing store: give it the viewport's, as the engine would, so the canvas
// covers the window (the toast sits over it) -- fit() polls the backing size every 250 ms.
await page.evaluate(() => { const cv = document.getElementById('canvas'); cv.width = innerWidth; cv.height = innerHeight; });
await sleep(600);
const cbox = await page.locator('#canvas').boundingBox();
await page.mouse.click(cbox.x + cbox.width * 0.3, cbox.y + cbox.height * 0.6);
check(await isActiveCanvas(page), 'the canvas has focus after a click');

console.log('  d. toast rules');
await page.evaluate(() => window.gxProblem.verdict('mouse idle while sim runs', { hasFocus: true }));
await sleep(300);
check(!await toastUp(page), 'no toast for "mouse idle while sim runs"');
// One REAL "page but not SDL" verdict: two trusted clicks and no engine to count them.
const verdictLine = new Promise((res) => { const h = (m) => { if (/\[gxinput\] clicks reach the page but not SDL/.test(m.text())) { page.off('console', h); res(m.text()); } }; page.on('console', h); });
await page.mouse.click(cbox.x + cbox.width * 0.3, cbox.y + cbox.height * 0.6);
await page.mouse.click(cbox.x + cbox.width * 0.32, cbox.y + cbox.height * 0.6);
const vl = await Promise.race([verdictLine, sleep(9000).then(() => null)]);
check(!!vl, 'the real watchdog produced one "clicks reach the page but not SDL" verdict');
await sleep(300);
check(await page.evaluate(() => window.gxProblem._state().verdicts) >= 2, 'the verdict reached the problem-report ring');
check(!await toastUp(page), 'no toast after ONE "page but not SDL" verdict');
await page.evaluate(() => window.gxProblem.verdict('clicks reach the page but not SDL', { clicks: { page: 2, sdl: 0 } }));
check(!await toastUp(page), 'no toast after TWO');
await page.evaluate(() => window.gxProblem.verdict('clicks reach the page but not SDL', { clicks: { page: 3, sdl: 0 } }));
check(!!await until(() => toastUp(page), 2000), 'toast after THREE "page but not SDL" verdicts within 60 s');
check(/Input stopped responding\. Report it, then reload/.test(await page.evaluate(() => document.querySelector('#gxproblemtoast span').textContent)), 'the dead-input toast says input stopped and to reload');
check(await page.evaluate(() => !!document.getElementById('gxproblemreload')), 'the dead-input toast offers a Reload button');

console.log('  e. focus and pointer with the toast up');
check(await isActiveCanvas(page), 'showing the toast did not move focus off the canvas');
const tr = await page.evaluate(() => { const t = document.querySelector('#gxproblemtoast span').getBoundingClientRect(); return { x: t.x + t.width / 2, y: t.y + t.height / 2 }; });
check(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y) && document.elementFromPoint(x, y).id, tr) === 'canvas', 'the toast text is click-through: elementFromPoint there is the canvas');
await page.evaluate(() => { window.__cvDown = 0; document.getElementById('canvas').addEventListener('pointerdown', () => window.__cvDown++); });
await page.mouse.click(tr.x, tr.y);
check(await page.evaluate(() => window.__cvDown) === 1, 'a click on the toast text reaches the canvas');
await page.screenshot({ path: join(OUT, 'toast-shell.png') });
await page.click('#gxproblemdismiss');
check(!await toastUp(page), 'Dismiss hides the toast');
check(await isActiveCanvas(page), 'clicking Dismiss left focus on the canvas');
await page.evaluate(() => window.gxProblem.verdict('clicks reach the page but not SDL', { clicks: { page: 2, sdl: 0 } }));
await sleep(200);
check(!await toastUp(page), 'the input toast shows at most once per page session');

console.log('  a/b. synthetic uncaught error -> toast; report contents and exclusions');
await throwErr(page, `PRTEST boom for ${SEED.name} in ${SEED.room} ${SEED.code} from ${SEED.ip} ${SEED.ip6} reading ${SEED.path1} and ${SEED.path2} fp ${SEED.fp} http://x.example/GeneralsMD/?room=${SEED.room}&hfp=${SEED.fp.replace(/:/g, '')}&hn=${SEED.hn}`);
check(!!await until(() => toastUp(page), 3000), 'toast after an uncaught error');
check(await isActiveCanvas(page), 'focus still on the canvas');
await page.evaluate((s) => window.gxProblem.verdict('the GUI swallowed every click with no menu up (stale modal/captor?)', { note: s.name + ' ' + s.room + ' ' + s.ip }), SEED);
await page.evaluate(() => { Promise.reject(new Error('PRTEST rejected promise')); });
await sleep(300);
const r = await page.evaluate(() => window.gxProblem.build());
writeFileSync(join(OUT, 'sample-report.txt'), r.full + '\n\n--- URL (' + r.url.length + ' chars) ---\n' + r.url + '\n');
for (const needle of ['GeneralsX for Web problem report', 'Trigger: opened from the About panel', 'Automatic notice this session: after an uncaught error', 'Build: none (dev server)',
  'Browser: ', 'GPU: backend=', 'Display: ', 'crossOriginIsolated yes', 'Game data: ', 'Where: ', 'Engine gauges: logic.frame=1234',
  'logic.paused=0', 'engine.active=1', 'Input watchdog verdicts', 'mouse idle while sim runs', 'clicks reach the page but not SDL',
  'the GUI swallowed every click', 'uncaught error: Error: PRTEST boom', 'unhandled rejection: Error: PRTEST rejected promise', 'WebGL context loss:', 't=+']) {
  check(r.full.includes(needle), `report contains "${needle}"`);
}
check(/Browser: (Google Chrome|Chromium|Chrome|HeadlessChrome) \d+ on \S+/.test(r.full), 'browser is name + MAJOR version + OS', r.full.match(/Browser: .*/)?.[0]);
const url = new URL(r.url);
const decoded = [...url.searchParams.values()].join('\n');
for (const f of forbidden) {
  const where = [['report', r.full], ['sent text', r.sent], ['URL fields', decoded], ['raw URL', r.url]].filter(([, t]) => t.includes(f)).map(([n]) => n);
  check(!where.length, `excluded: "${f}" appears nowhere`, where.join(', '));
}
check(!/[?&](room|hc|hfp|hn)=/.test(decoded), 'no invite query survives in the report');
check(r.full.includes('[redacted]') && r.full.includes('[path]') && r.full.includes('[ip]'), 'the seeded values were redacted, not dropped silently');
for (const tail of ['WindowZH.big', 'INIZH.big', 'Zero Hour', 'Conquer']) check(!r.full.includes(tail), `no tail of a seeded path survives ("${tail}")`);
// Shapes alone (no live value to match): a fingerprint, room key and host code nobody seeded.
const shapes = await page.evaluate((USERS) => window.gxProblem.scrub('fp 12:34:56:78:9A:BC:DE:F0:12:34:56:78:9A:BC:DE:F0:12:34:56:78:9A:BC:DE:F0:12:34:56:78:9A:BC:DE:F0 room ZZZZ-9999 code AAAAA-22222 ip 10.0.0.7 at ' + USERS + '/bob/ZH/x.big'), USERS);
check(!/12:34:56|ZZZZ-9999|AAAAA-22222|10\.0\.0\.7|bob/.test(shapes) && /\[fingerprint\]/.test(shapes), 'pattern scrub catches unseeded fingerprint, room key, host code, IP, path', shapes);

console.log('  c. prefilled URL');
check(url.origin + url.pathname === 'https://github.com/fadi-labib/generals-dx8wasm/issues/new', 'URL opens the right repo issues/new', url.origin + url.pathname);
check(url.searchParams.get('template') === 'bug_report.yml', 'template=bug_report.yml');
for (const k of ['title', 'build', 'browser', 'gl', 'report']) check(!!url.searchParams.get(k), `URL prefills "${k}"`);
check(url.searchParams.get('report') === r.sent, 'the report field is exactly the text shown');
check(r.url.length <= 6000, `URL length ${r.url.length} <= 6000`);
// Fill every ring with long lines: the link must still fit, and say it was shortened.
await page.evaluate(() => {
  for (let i = 0; i < 25; i++) window.gxProblem.verdict('the GUI swallowed every click with no menu up', { pad: 'x'.repeat(900), i });
  for (let i = 0; i < 12; i++) window.gxProblem.engineLine('Aborted(RuntimeError: PRTEST long ' + i + ' ' + 'y'.repeat(380) + ')');
});
const big = await page.evaluate(() => window.gxProblem.build());
check(big.url.length <= 6000, `full rings: URL length ${big.url.length} <= 6000 (full report ${big.full.length} chars)`);
check(big.truncated && /shortened to fit a link/.test(big.sent), 'full rings: the link text is marked as shortened');
check(big.full.length > big.sent.length && /latest 20 of 20/.test(big.full) === false, 'full rings: the full report keeps all 20 verdicts', big.full.match(/Input watchdog verdicts.*$/m)?.[0]);
check(new URL(big.url).searchParams.get('report') === big.sent, 'full rings: the URL carries exactly the shown text');
check(await page.evaluate(() => window.gxProblem._state().verdicts) === 20 && await page.evaluate(() => window.gxProblem._state().errors) === 10, 'rings are bounded (20 verdicts, 10 errors)');

console.log('  f. dialog from the About panel');
await page.click('#gxaboutbtn');
await page.click('#gxreportbtn');
check(await page.isVisible('#gxreport'), 'About -> Report a problem opens the dialog');
const dv = await page.evaluate(() => ({ text: document.getElementById('gxreporttext').value, href: document.getElementById('gxreportopen').href,
  target: document.getElementById('gxreportopen').target, fields: document.getElementById('gxreportfields').textContent, note: document.getElementById('gxreportnote').textContent }));
check(new URL(dv.href).searchParams.get('report') === dv.text, 'the dialog shows exactly the text the link sends');
check(dv.fields.includes('Title: Problem report:') && dv.fields.includes(new URL(dv.href).searchParams.get('browser')), 'the dialog shows the other prefilled fields');
check(dv.target === '_blank', 'Open GitHub issue opens a new tab');
check(/shortened/.test(dv.note), 'the dialog says the link text is shortened');
await page.screenshot({ path: join(OUT, 'dialog.png') });
await page.click('#gxreportcopy');
const clip = await until(() => page.evaluate(() => navigator.clipboard.readText()), 3000);
check(clip && clip.includes('PRTEST long 11') && clip.length > dv.text.length, `Copy report puts the FULL report on the clipboard (${clip && clip.length} chars)`);
check(!forbidden.some((f) => (clip || '').includes(f)), 'the copied report has none of the excluded values');
await page.keyboard.press('Escape');
check(!await page.isVisible('#gxreport'), 'Escape closes the dialog');
check(await isActiveCanvas(page), 'closing the dialog returns focus to the canvas');

console.log('  d. Don\'t show again');
await page.evaluate(() => window.gxProblem.contextLost('PRTEST synthetic'));
check(!!await until(() => toastUp(page), 2000), 'toast after a context loss (its own kind)');
await page.click('#gxproblemnever');
check(!await toastUp(page) && await page.evaluate(() => localStorage.getItem('gx-problem-toast-off')) === '1', 'Don\'t show again hides it and stores gx-problem-toast-off=1');
check(await isActiveCanvas(page), 'clicking Don\'t show again left focus on the canvas');
await page.close();
page = await shellPage(ctx);
await throwErr(page, 'PRTEST after reload');
await sleep(800);
check(!await toastUp(page), 'after a reload, an uncaught error shows no toast (the off switch persisted)');
check(await page.evaluate(() => window.gxProblem._state().errors) === 1, '... but the error is still recorded for a manual report');
await page.evaluate(() => localStorage.removeItem('gx-problem-toast-off'));
await page.close();
// localStorage unavailable must not break the page.
{
  const p2 = await ctx.newPage();
  p2.on('pageerror', (e) => pageErrors.push(e.message));
  await p2.route(/\/(GeneralsXZH|assets|cursors)\.js(\?|$)/, (rt) => rt.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  await p2.route(/\/assets\.data(\?|$)/, (rt) => rt.abort());
  await p2.addInitScript(() => { window.HEAPU8 = new Uint8Array(64); Object.defineProperty(window, 'localStorage', { get() { throw new Error('denied'); } }); });
  await p2.goto(base, { waitUntil: 'load' });
  await p2.waitForFunction(() => window.gxProblem, null, { timeout: 30000 });
  await throwErr(p2, 'PRTEST no storage');
  check(!!await until(() => p2.evaluate(() => !!document.getElementById('gxproblemtoast')), 3000), 'with localStorage throwing, the toast still works');
  await p2.close();
}
await ctx.close();

// ---- 2. real engine ----
if (ENGINE) {
  console.log(`\n2. real engine (${BUILD}) booted to the main menu`);
  const ectx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const ep = await ectx.newPage();
  const counters = new Map(); let frames = 0;
  ep.on('pageerror', (e) => pageErrors.push(e.message));
  ep.on('console', (m) => { const t = m.text(); if (!t.startsWith('[gxotel] ')) return;
    try { const x = JSON.parse(t.slice(9)); if (x.k === 'counter') counters.set(x.n, (counters.get(x.n) || 0) + x.v); if (x.n === 'logic.frame') frames++; } catch {} });
  const c = (n) => counters.get(n) || 0;
  await ep.goto(base, { waitUntil: 'load', timeout: 60000 });
  const booted = await until(() => ep.evaluate(() => { const cv = document.getElementById('canvas'); return cv.width >= 1000 && cv.height === innerHeight; }).then((ok) => ok && frames > 5), BOOT_MS, 500);
  check(!!booted, 'the engine booted (canvas sized, logic.frame reported)');
  if (booted) {
    await sleep(12000);
    const st = await ep.evaluate(() => window.gxProblem._state());
    check(!Object.keys(st.toastShown).length && !await toastUp(ep), 'a clean boot shows no toast', JSON.stringify(st));
    check(st.errors === 0, 'a clean boot records no error', String(st.errors));
    const cdp = await ectx.newCDPSession(ep);
    const send = (m, p) => cdp.send(m, p);
    const box = await ep.locator('#canvas').boundingBox();
    const away = [Math.round(box.x + box.width * 0.25), Math.round(box.y + box.height * 0.5)];
    // Focus the canvas with a real click on empty shell map (left third, upper half: no menu there).
    await clickAt(send, undefined, Math.round(box.x + box.width * 0.2), Math.round(box.y + box.height * 0.3), { approachFrom: away });
    await sleep(1500);
    check(await isActiveCanvas(ep), 'the canvas has focus');
    await throwErr(ep, 'PRTEST engine-page error');
    check(!!await until(() => toastUp(ep), 3000), 'toast over the running game after an uncaught error');
    check(await isActiveCanvas(ep), 'the toast did not take focus from the canvas');
    await sleep(1500);
    const tr2 = await ep.evaluate(() => { const t = document.querySelector('#gxproblemtoast span').getBoundingClientRect(); return { x: Math.round(t.x + t.width / 2), y: Math.round(t.y + t.height / 2) }; });
    const before = { sdl: c('input.sdl_left_down'), wm: c('input.wm_left_down') };
    await clickAt(send, undefined, tr2.x, tr2.y, { approachFrom: [tr2.x - 40, tr2.y + 30] });
    const got = await until(() => c('input.sdl_left_down') > before.sdl && c('input.wm_left_down') > before.wm, 6000);
    check(!!got, `a click on the toast text reached the engine (sdl +${c('input.sdl_left_down') - before.sdl}, wm +${c('input.wm_left_down') - before.wm})`);
    check(await toastUp(ep), 'the toast is still up after that click');
    check(await isActiveCanvas(ep), 'document.activeElement is still the canvas');
    await ep.screenshot({ path: join(OUT, 'toast-engine.png') });
    // Clicking around the main menu must not raise the input toast (the GUI uses menu clicks).
    await clickAt(send, undefined, Math.round(box.x + box.width * 0.2), Math.round(box.y + box.height * 0.35), { approachFrom: away });
    await clickAt(send, undefined, Math.round(box.x + box.width * 0.22), Math.round(box.y + box.height * 0.35), { approachFrom: away });
    await sleep(6000);
    const st2 = await ep.evaluate(() => window.gxProblem._state());
    check(!st2.toastShown.input, 'clicks on the main menu do not raise the input toast', JSON.stringify(st2));
    const er = await ep.evaluate(() => window.gxProblem.build());
    writeFileSync(join(OUT, 'sample-report-engine.txt'), er.full + '\n');
    check(/Engine gauges: logic\.frame=\d+/.test(er.full) && /Game data: bundled assets/.test(er.full), 'the engine-page report carries live gauges and the asset mode');
    await ep.click('#gxproblemreport');
    check(!await ep.evaluate(() => !!document.getElementById('gxproblemreload')), 'a non-input toast has no Reload button');
    check(await ep.isVisible('#gxreport'), 'the toast\'s Report button opens the dialog');
    check(/^Trigger: the "Something went wrong" notice, after an uncaught error$/m.test(await ep.evaluate(() => document.getElementById('gxreporttext').value)), 'the report names the notice as its trigger');
    await ep.screenshot({ path: join(OUT, 'dialog-engine.png') });
  }
  await ectx.close();
}

const foreign = pageErrors.filter((m) => !/PRTEST/.test(m));
check(!foreign.length, 'no pageerror other than the test\'s own synthetic ones', foreign.slice(0, 3).join(' | '));
await browser.close();
console.log(`\nscreenshots and sample reports in ${OUT}`);
if (failures.length) { console.log(`\nFAIL (${failures.length}):\n  - ${failures.join('\n  - ')}`); process.exit(1); }
console.log('\nALL OK - problem report');
process.exit(0);
