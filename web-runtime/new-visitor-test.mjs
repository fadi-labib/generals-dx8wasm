// SPDX-License-Identifier: GPL-3.0-or-later
// A new visitor's whole first evening, in a real browser with a normal (persistent) profile:
//   open the site -> import a real Zero Hour folder through the wizard -> Play -> main menu ->
//   skirmish -> save -> close the page -> come back -> load that save from the main menu.
//
// The site is either dist/ (served WITHOUT COOP/COEP headers, so coi-serviceworker.js has to do its
// job like on static hosting) or SITE_URL. Against SITE_URL nothing is written to the site: the game
// files go into this test's own browser profile, which is deleted at the end.
//
// The folder dialog itself cannot be driven by a test:
//   firefox  the wizard uses <input webkitdirectory>; Playwright fills it. That is the shipped path.
//   chrome   showDirectoryPicker() has no automation. It is replaced by a stand-in that serves the
//            same files; everything after the dialog is shipped code. NATIVE_PICKER=0 removes the
//            API instead, so Chrome takes Firefox's path.
//
// Oracles are values: the logic.frame gauge, the engine's own "Shell::doPush" lines, files in
// /gxuser, and the peak of the samples sent to the speakers.
//
// Usage: GAME_DIR="/path/to/Zero Hour" BROWSER=chrome|firefox [SITE_URL=https://host/]
//        [DIST=dist] [HEADED=1] node web-runtime/new-visitor-test.mjs
// SCREEN_CMD=grim takes the pictures from the screen itself (a real window, HEADED=1, in a Wayland session).
// Needs about 3 GB free in TMPDIR and the .wnd layouts ci.sh extracts (WND_DIR overrides).
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox } from 'playwright';
import { parseWnd, toCanvas } from '../scripts/wnd-coords.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const BROWSER = process.env.BROWSER || 'chrome';
const GAME_DIR = process.env.GAME_DIR;
const PORT = Number(process.env.PORT || 8440);
const DIST = process.env.DIST || join(repo, 'dist');
const OUT = process.env.OUT || `/tmp/new-visitor-${BROWSER}`;
const NATIVE = process.env.NATIVE_PICKER !== '0';
const WND = process.env.WND_DIR || join(repo, 'build', 'asset-work', 'wnd-all', 'Window', 'Menus');
if (!GAME_DIR || !existsSync(join(GAME_DIR, 'INIZH.big'))) { console.error('set GAME_DIR to a Zero Hour folder (the one with INIZH.big)'); process.exit(2); }
if (!existsSync(join(WND, 'MainMenu.wnd'))) { console.error(`no .wnd layouts in ${WND}; scripts/ci.sh extracts them`); process.exit(2); }
mkdirSync(OUT, { recursive: true });

const t0 = Date.now();
const log = (s) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(5)}s  ${s}`);
const failures = [];
const check = (ok, msg, extra) => { log(`${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`); if (!ok) failures.push(msg); return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Stop extends Error {}

let base = process.env.SITE_URL ? process.env.SITE_URL.replace(/\/*$/, '/') : '', srv = null;
if (!base) {
  const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };
  srv = createServer((q, s) => {
    let p = decodeURIComponent(q.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
    let st; try { st = statSync(join(DIST, p)); } catch { s.writeHead(404).end(); return; }
    s.writeHead(200, { 'Content-Type': MIME[extname(p)] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-cache' });
    createReadStream(join(DIST, p)).pipe(s);
  });
  await new Promise((r) => srv.listen(PORT, '127.0.0.1', r));
  base = `http://127.0.0.1:${PORT}/`;
}

const profile = mkdtempSync(join(tmpdir(), 'gx-visitor-'));
const VW = 1280, VH = 800, opts = { headless: !process.env.HEADED, viewport: { width: VW, height: VH } };
const ctx = BROWSER === 'firefox'
  ? await firefox.launchPersistentContext(profile, { ...opts, firefoxUserPrefs: { 'media.volume_scale': '0.0' } })
  : await chromium.launchPersistentContext(profile, { ...opts, channel: 'chrome', args: ['--mute-audio', '--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu'] });

await ctx.addInitScript(({ stub, noPicker }) => {
  try { localStorage.setItem('gx-gl-hint-dismissed', '1'); } catch {}
  let mod;      // engine stderr -> console, only the line that names the menu being opened
  Object.defineProperty(window, 'Module', { configurable: true, enumerable: true, get() { return mod; }, set(v) {
    mod = v;
    if (v && typeof v === 'object' && !v.__wrapped) { v.__wrapped = true; const o = v.printErr;
      v.printErr = (t) => { if (/Shell::doPush\(\) called with layoutFile/.test(t)) console.log('[gxshell] ' + t); if (o) o(t); }; } } });
  // Listen to what goes to the speakers: an analyser beside every connection to a destination.
  window.__peak = 0; const taps = new Map(), conn = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...a) {
    if (to instanceof AudioDestinationNode && !(this instanceof AnalyserNode)) {
      if (!taps.has(this.context)) { const an = this.context.createAnalyser(); an.fftSize = 2048; taps.set(this.context, an);
        const buf = new Float32Array(2048);
        setInterval(() => { an.getFloatTimeDomainData(buf); for (const x of buf) if (Math.abs(x) > window.__peak) window.__peak = Math.abs(x); }, 40); }
      conn.call(this, taps.get(this.context));
    }
    return conn.call(this, to, ...a);
  };
  window.__audioStates = () => [...taps.keys()].map((c) => c.state);
  if (noPicker) { delete window.showDirectoryPicker; delete window.showOpenFilePicker; }
  if (stub) window.showDirectoryPicker = () => new Promise((res) => {
    const inp = Object.assign(document.createElement('input'), { type: 'file', webkitdirectory: true });
    inp.onchange = () => {
      const dir = (name) => { const kids = new Map(); return { kind: 'directory', name, kids,
        async getDirectoryHandle(n) { const k = kids.get(n); if (!k || k.kind !== 'directory') throw new DOMException(n, 'NotFoundError'); return k; },
        async getFileHandle(n) { const k = kids.get(n); if (!k || k.kind !== 'file') throw new DOMException(n, 'NotFoundError'); return k; },
        async *values() { yield* kids.values(); } }; };
      const root = dir('game');
      for (const f of inp.files) { let d = root; const parts = f.webkitRelativePath.split('/').slice(1);
        for (const p of parts.slice(0, -1)) { if (!d.kids.has(p)) d.kids.set(p, dir(p)); d = d.kids.get(p); }
        d.kids.set(f.name, { kind: 'file', name: f.name, async getFile() { return f; } }); }
      res(root); };
    inp.click(); });
}, { stub: BROWSER !== 'firefox' && NATIVE, noPicker: BROWSER !== 'firefox' && !NATIVE });

let page, frames, pushes, fatal, consoleBad = [];
function watch(p) {
  page = p; frames = []; pushes = []; fatal = [];
  p.on('console', (m) => {
    const t = m.text();
    if (t.startsWith('[gxotel] ')) { try { const r = JSON.parse(t.slice(9)); if (r.n === 'logic.frame') frames.push(r.v); } catch {} return; }
    if (t.startsWith('[gxshell] ')) { pushes.push(t); return; }
    // coi-serviceworker.js reloads the first visit once, which aborts the wasm download.
    if (/wasm streaming compile failed: AbortError/.test(t)) return;
    if (/abort\(|Aborted|RuntimeError|out of memory|Cannot enlarge memory/i.test(t)) fatal.push(t.slice(0, 300));
    if (m.type() === 'error') consoleBad.push(t.slice(0, 200));
  });
  p.on('pageerror', (e) => fatal.push('pageerror: ' + e.message));
  p.on('crash', () => fatal.push('the page crashed'));
}
const shot = async (n) => { try {
  if (process.env.SCREEN_CMD) execFileSync(process.env.SCREEN_CMD, [join(OUT, `${n}.png`)]);
  else await page.screenshot({ path: join(OUT, `${n}.png`), timeout: 20000 });
} catch {} };
// The game must be visible, not only running. Judged on the middle of the picture, which is game in
// every layout. Headless Firefox often leaves a canvas drawn by a worker out of its screenshots, so
// there the canvas itself is copied, several times (it can also be between two frames).
async function picture(n, what) {
  await shot(n);
  let sd = 0;
  const fromCanvas = BROWSER === 'firefox' && !process.env.SCREEN_CMD;
  for (const end = Date.now() + (fromCanvas ? 30000 : 8000); sd <= 10 && Date.now() < end; await sleep(200)) {
    if (!fromCanvas && sd) await shot(n);
    const png = fromCanvas ? null : 'data:image/png;base64,' + readFileSync(join(OUT, `${n}.png`)).toString('base64');
    sd = await page.evaluate(async (png) => {
      let src = document.querySelector('#canvas');
      if (png) { src = new Image(); src.src = png; await src.decode(); }
      const c = document.createElement('canvas'); c.width = 80; c.height = 50; const g = c.getContext('2d');
      g.drawImage(src, src.width * 0.2, src.height * 0.2, src.width * 0.5, src.height * 0.35, 0, 0, 80, 50);
      const d = g.getImageData(0, 0, 80, 50).data; let k = 0, a = 0, q = 0;
      for (let i = 0; i < d.length; i += 4) { const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; k++; a += y; q += y * y; }
      return Math.sqrt(Math.max(0, q / k - (a / k) ** 2));
    }, png).catch(() => 0) || 0.1;
  }
  check(sd > 10, `${what}: the game is visible (contrast ${sd.toFixed(1)})`);
}
async function must(what, pred, ms) {
  const end = Date.now() + ms; let ok = false;
  while (!ok && Date.now() < end && !fatal.length) { ok = !!(await Promise.resolve(pred()).catch(() => false)); if (!ok) await sleep(250); }
  if (!check(ok, what, fatal[0] || `not within ${ms / 1000} s`)) { await shot('stopped'); throw new Stop(what); }
}
const title = () => page.evaluate(() => document.querySelector('#gxw-title')?.textContent || null);
const next = () => page.click('#gxw-next', { timeout: 15000 });

const L = Object.fromEntries(['MainMenu', 'SkirmishGameOptionsMenu', 'QuitMenu', 'PopupSaveLoad', 'SaveLoad'].map((n) => [n, parseWnd(join(WND, `${n}.wnd`))]));
async function click(layout, name, dy = 0) {
  const b = await page.locator('#canvas').boundingBox();
  const g = L[layout].get(name);
  const p = toCanvas({ x: g.x + g.w / 2, y: dy ? g.y + dy : g.y + g.h / 2, resW: g.resW, resH: g.resH }, b.width, b.height);
  const x = b.x + p.x, y = b.y + p.y;
  await page.mouse.move(b.x + b.width * 0.25, b.y + b.height * 0.5); await sleep(300);
  await page.mouse.move(x, y, { steps: 6 }); await sleep(250);
  await page.mouse.down(); await sleep(120); await page.mouse.up(); await sleep(900);
}
const savs = () => page.evaluate(() => {
  const FS = Module.FS, out = [];
  const walk = (d) => { for (const n of FS.readdir(d)) { if (n === '.' || n === '..') continue; const f = `${d}/${n}`, s = FS.stat(f); if (FS.isDir(s.mode)) walk(f); else if (/\.sav$/i.test(n)) out.push(f + ':' + s.size); } };
  walk('/gxuser'); return out;
});
const pushed = (n, from = 0) => pushes.slice(from).some((p) => p.includes(n));
const rewound = (from) => { for (let i = Math.max(1, from); i < frames.length; i++) if (frames[i] < frames[i - 1]) return i; return -1; };
async function menuUp(ms) {
  await must('the main menu opens', () => pushed('MainMenu.wnd') && frames.length > 60, ms);
  await sleep(8000);                                     // the menu slides in
  for (let i = 0; i < 12; i++) { await page.mouse.move(40 + i * 5, 650 - i * 4); await sleep(30); }
}
async function rate(what) {
  const a = frames.at(-1); await sleep(10000); const r = (frames.at(-1) - a) / 10;
  check(r > 25, `${what}: ${r.toFixed(1)} game steps a second (30 is full speed)`);
}
async function sound(what) {
  await page.evaluate(() => { window.__peak = 0; }); await sleep(8000);
  const s = await page.evaluate(() => ({ peak: window.__peak, states: window.__audioStates() }));
  check(s.peak > 0.001, `${what}: sound reaches the speakers (peak ${s.peak.toFixed(3)}, ${s.states.join('/')})`);
}

try {
  log(`${BROWSER} ${ctx.browser()?.version() || ''} on ${base}`);
  watch(ctx.pages()[0] || await ctx.newPage());
  await page.goto(base, { waitUntil: 'load', timeout: 60000 });
  await must('first visit: the welcome step appears', async () => (await title()) === 'GeneralsX for Web', 40000);
  await must('the page is cross-origin isolated', () => page.evaluate(() => crossOriginIsolated), 15000);
  await sleep(1000);                                     // the service worker may still reload once
  await next();
  await must('the browser check finishes', () => page.evaluate(() => document.querySelectorAll('#gxw-host li').length >= 4), 15000);
  await shot('1-browser-check');
  if (!check(await page.isEnabled('#gxw-next'), 'the browser check lets this browser continue', (await page.innerText('#gxw-host')).replace(/\s+/g, ' '))) throw new Stop('blocked');
  await next();
  await must('the folder step appears', async () => (await title()) === 'Find your game', 5000);
  await shot('2-folder');
  const fc = page.waitForEvent('filechooser', { timeout: 15000 });
  await page.click('#gxw-host button:has-text("Choose folder")');
  await (await fc).setFiles(GAME_DIR, { timeout: 120000 });
  await must('the game folder is recognised', () => page.isEnabled('#gxw-next'), 120000);
  await shot('3-scanned');
  await next();
  await must('the "What to install" step appears', async () => (await title()) === 'What to install', 5000);
  if (await page.$('#gxw-group-movies')) await page.check('#gxw-group-movies');
  await shot('4-content'); await next();
  await must('the "How to play" step appears', async () => (await title()) === 'How to play', 5000);
  await next(); await sleep(500); await shot('5-review');
  const ti = Date.now(); await next();
  await must('the import finishes', async () => { const e = await page.innerText('#gxw-host'); if (/Start over/.test(e)) fatal.push('install error: ' + e.replace(/\s+/g, ' ')); return (await title()) === 'Ready to play'; }, 900000);
  log(`      import took ${((Date.now() - ti) / 1000).toFixed(0)} s; ${(await page.innerText('#gxw-host')).split('\n')[0]}`);
  await next();
  const tb = Date.now();
  await sleep(6000); await shot('6-booting');
  // The intro movies play when they were imported; Esc skips one, as a player would.
  for (let i = 0; i < 40 && !pushed('MainMenu.wnd') && !fatal.length; i++) { await page.keyboard.press('Escape', { delay: 120 }); await sleep(2000); }
  await menuUp(240000);
  log(`      Play -> main menu ${((Date.now() - tb) / 1000).toFixed(0)} s`);
  await picture('7-menu', 'main menu'); await sound('main menu');

  let mark = pushes.length;
  await click('MainMenu', 'ButtonSinglePlayer'); await sleep(1500); await click('MainMenu', 'ButtonSkirmish');
  await must('SOLO PLAY -> SKIRMISH opens the setup', () => pushed('SkirmishGameOptionsMenu.wnd', mark), 20000);
  await sleep(2500);
  let fm = frames.length; await click('SkirmishGameOptionsMenu', 'ButtonStart');
  await must('START begins a match', () => { const i = rewound(fm); return i >= 0 && frames.length - i > 60; }, 180000);
  await sleep(4000); await picture('8-match', 'skirmish'); await rate('skirmish'); await sound('skirmish');

  const saves = await savs();
  await page.keyboard.press('Escape', { delay: 120 }); await sleep(1500);
  await click('QuitMenu', 'ButtonSaveLoad'); await sleep(1500);
  await click('PopupSaveLoad', 'ButtonSave'); await sleep(1000); await shot('9-save');
  await click('PopupSaveLoad', 'ButtonSaveDescConfirm');
  await must('saving writes a save file', async () => (await savs()).length > saves.length, 60000);
  const savedAt = frames.at(-1); await sleep(6000);      // browser storage is flushed in the background
  log(`      saved near frame ${savedAt}: ${(await savs()).join(' ')}`);
  check(!fatal.length, 'no crash or page error on the first visit', fatal[0]);

  // ---- the next day ----
  const old = page; watch(await ctx.newPage()); await old.close();
  const tr = Date.now(); await page.goto(base, { waitUntil: 'load', timeout: 60000 });
  await sleep(4000);
  check((await title()) === null, 'coming back: no import wizard', await title());
  await page.mouse.click(300, 300);
  for (let i = 0; i < 40 && !pushed('MainMenu.wnd') && !fatal.length; i++) { await page.keyboard.press('Escape', { delay: 120 }); await sleep(2000); }
  await menuUp(240000);
  log(`      return visit -> main menu ${((Date.now() - tr) / 1000).toFixed(0)} s`);
  check((await savs()).length > saves.length, 'the save survived closing the page');
  await click('MainMenu', 'ButtonLoadReplay'); await sleep(1500);
  await click('MainMenu', 'ButtonLoadGame'); await sleep(2500);
  await click('SaveLoad', 'ListboxGames', 12); await shot('10-load');   // full-screen layout, and no "new game" row
  fm = frames.length; await click('SaveLoad', 'ButtonLoad'); await sleep(1000);
  await click('SaveLoad', 'ButtonLoadConfirm');
  // The shell world's own frame can be above or below the save's, so look for a jump to the save.
  await must(`loading it continues the match (near frame ${savedAt})`, () => frames.slice(fm).some((f, i, a) => i && Math.abs(f - a[i - 1]) > 40 && Math.abs(f - savedAt) < 150), 180000);
  await sleep(5000); await picture('11-loaded', 'loaded match'); await rate('loaded match'); await sound('loaded match');
  check(!fatal.length, 'no crash or page error on the second visit', fatal[0]);
} catch (e) {
  if (!(e instanceof Stop)) { failures.push(String(e)); log('harness error: ' + (e.stack || e)); await shot('error'); }
}
if (consoleBad.length) log(`      console errors (${consoleBad.length}): ${[...new Set(consoleBad)].slice(0, 6).join(' | ')}`);
await ctx.close(); srv?.close();
rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });     // this run's own temp profile
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: new visitor, ${BROWSER} -- ${failures.length} failing; screenshots in ${OUT}`);
process.exit(failures.length ? 1 : 0);
