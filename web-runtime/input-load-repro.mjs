// SPDX-License-Identifier: GPL-3.0-or-later
// OPEN-ITEMS §0p, 2026-12-13 load experiment. ONE run = boot, start a skirmish, then for DUR_S seconds
// move / left-click terrain / press+release ESC / presses whose mouse-up lands outside the canvas, on a
// background tab or after a window blur, sampling every hop counter once a second -- all while a
// controlled CPU load THIS SCRIPT started runs (stress-ng, own process group, always killed). When the
// load stops, 45 s of recovery probes classify an occurrence TRANSIENT (input comes back) or STICKY
// (still dead >= 30 s after the load stopped -- the player-facing bug).
//
// Usage: LOAD_PCT=0|50|100|200 [MODE=outside|blur|esc|clicks|flood: single-shape mechanism runs; flood = page-thread pointermove bursts, FLOOD_MS=1500] [RUN=label] [DUR_S=150] [THROTTLE=4] [MODE=stuck] \
//          node web-runtime/input-load-repro.mjs
//   LOAD_PCT   stress-ng workers = round(LOAD_PCT/100 * logical cores); load runs from just before START
//              until the match phase ends (the shell/boot runs on a quiet machine).
//   THROTTLE   also CDP Emulation.setCPUThrottlingRate on the game page (page-only starvation).
//   MODE=stuck force SDL to believe LEFT is held (synthetic pointerdown the browser never saw, i.e. a
//              lost mouse-up) and watch whether real clicks recover: tests the mechanism, no load.
// Result: $OUT/<RUN>.json and one summary line "RESULT {...}". Serves build/wasm-engine-release on PORT.
import { spawn, execSync, spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { chromium } from 'playwright';
import { parseWnd, toCanvas } from '../scripts/wnd-coords.mjs';
import { clickAt, waitFrames } from '../scripts/cdp-input.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : Number(process.env[k]));
const PORT = env('PORT', 8290);
const BUILD = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
const LOAD_PCT = env('LOAD_PCT', 0);
const DUR_S = env('DUR_S', 150);
const RECOVER_S = env('RECOVER_S', 45);
const THROTTLE = env('THROTTLE', 0);
const MODE = process.env.MODE || '';
const RUN = process.env.RUN || `L${LOAD_PCT}${THROTTLE ? 't' + THROTTLE : ''}${MODE ? '-' + MODE : ''}-${Date.now() % 100000}`;
const OUT = process.env.OUT || '/tmp/input-load-repro';
const BOOT_MS = env('BOOT_MS', 300000);
const MATCH_MS = env('MATCH_MS', 300000);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const T = () => (Date.now() - t0) / 1000;
const log = (s) => console.log(`${T().toFixed(0).padStart(5)}s ${s}`);
const cores = os.cpus().length;
const WORKERS = Math.round(LOAD_PCT / 100 * cores);

const WND = join(repo, 'build', 'asset-work', 'wnd-all', 'Window', 'Menus');
const mainMenu = parseWnd(join(WND, 'MainMenu.wnd'));
const skirmishMenu = parseWnd(join(WND, 'SkirmishGameOptionsMenu.wnd'));
const quitMenu = parseWnd(join(WND, 'QuitMenu.wnd'));
const centre = (gadgets, name, bw, bh) => {
  const g = gadgets.get(name); if (!g) throw new Error(`gadget ${name} missing`);
  return toCanvas({ x: g.x + g.w / 2, y: g.y + g.h / 2, resW: g.resW, resH: g.resH }, bw, bh);
};

// ---- load generator: ours only, own process group, bounded by --timeout as a second safety net ----
let loadProc = null;
function startLoad(seconds) {
  if (!WORKERS) return;
  loadProc = spawn('stress-ng', ['--cpu', String(WORKERS), '--timeout', `${seconds}s`, '--quiet'], { detached: true, stdio: 'ignore' });
  loadProc.unref();
  log(`load ON: stress-ng --cpu ${WORKERS} (${LOAD_PCT}% of ${cores} cores), pid ${loadProc.pid}, loadavg ${os.loadavg().map((x) => x.toFixed(1)).join(' ')}`);
}
function stopLoad() {
  if (!loadProc) return;
  try { process.kill(-loadProc.pid, 'SIGTERM'); } catch {}
  setTimeout(() => { try { process.kill(-loadProc.pid, 'SIGKILL'); } catch {} }, 3000);
  log('load OFF');
  loadProc = null;
}
process.on('exit', () => { try { if (loadProc) process.kill(-loadProc.pid, 'SIGKILL'); } catch {} });
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { stopLoad(); if (process.env.PEER) await browser.close().catch(() => {}); process.exit(130); });
const upStart = os.loadavg()[0];
const uptimeStart = execSync('uptime').toString().trim();
log(`uptime: ${uptimeStart}`);

// ---- server + browser ----
const srv = spawn('node', [join(repo, 'scripts', 'serve-game.mjs')], { env: { ...process.env, PORT: String(PORT), GX_BUILD_DIR: BUILD, MAP: '', EXTRA: '' }, cwd: repo, stdio: ['ignore', 'ignore', 'pipe'] });
let died = '';
srv.on('exit', (c) => { died = `serve-game exited (${c})`; });
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch {} });
for (let i = 0; i < 100 && !died; i++) { try { const r = await fetch(`http://127.0.0.1:${PORT}/`, { method: 'HEAD' }); if (r.ok || r.status === 404) break; } catch {} await sleep(200); }
if (died) { console.error(died); process.exit(1); }
const chromePath = existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
const browser = await chromium.launch({ headless: true, executablePath: chromePath,
  args: ['--use-gl=angle', `--use-angle=${process.env.GX_ANGLE || 'gl'}`, '--ignore-gpu-blocklist', '--enable-gpu', '--no-sandbox', '--disable-dev-shm-usage'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
await ctx.addInitScript(() => { try { localStorage.setItem('gx-gl-hint-dismissed', '1'); } catch (e) {} });
const page = await ctx.newPage();
await page.addInitScript(() => {
  let mod;
  Object.defineProperty(window, 'Module', { configurable: true, enumerable: true, get() { return mod; }, set(v) { mod = v;
    if (v && typeof v === 'object' && !v.__w) { v.__w = true; const o = v.printErr;
      v.printErr = function (t) { if (/winUnsetModal REFUSED/.test(t)) { console.log(t); } else if (/^\[gx(wm|quit)\]/.test(t) || /SDL|mouse|focus|blur|assert|abort|WARNING|error|fail/i.test(t)) console.log('[gxerr] ' + String(t).slice(0, 240)); if (o) o(t); }; } } });
  // page-side ground truth for the first hop: trusted left presses / releases that reached the DOM
  window.__pg = { down: 0, up: 0, upDoc: 0, blur: 0, vis: 0, cancel: 0, synthDown: 0 };
  const hook = () => {
    const cv = document.getElementById('canvas'); if (!cv) return;
    cv.addEventListener('pointerdown', (e) => { if (e.isTrusted && e.button === 0) window.__pg.down++; }, { capture: true, passive: true });
    cv.addEventListener('pointercancel', () => window.__pg.cancel++, { capture: true, passive: true });
    document.addEventListener('pointerup', (e) => { if (e.isTrusted && e.button === 0) window.__pg.upDoc++; }, { capture: true, passive: true });
    window.addEventListener('blur', () => window.__pg.blur++);
    document.addEventListener('visibilitychange', () => window.__pg.vis++);
  };
  addEventListener('DOMContentLoaded', hook);
});

const consoleRing = []; const counters = new Map(), gauges = new Map(), gaugeSeq = new Map(), clickLogs = [], verdicts = [], wmRefused = [], aborts = [];
page.on('console', (m) => {
  const t = m.text();
  if (t.startsWith('[gxotel] ')) {
    let r; try { r = JSON.parse(t.slice(9)); } catch { return; }
    if (r.k === 'counter') counters.set(r.n, (counters.get(r.n) || 0) + (r.v || 0));
    else if (r.k === 'gauge') { gauges.set(r.n, r.v); gaugeSeq.set(r.n, (gaugeSeq.get(r.n) || 0) + 1); }
    else if (r.k === 'log' && /^input\.click/.test(r.n)) clickLogs.push({ t: T(), n: r.n, d: r.d });
    return;
  }
  if (!/^\[gxotel\]|winUnsetModal REFUSED/.test(t)) { consoleRing.push(`${T().toFixed(1)} ${t.slice(0, 200)}`); if (consoleRing.length > 120) consoleRing.shift(); }
  if (t.startsWith('[gxinput] ')) { verdicts.push({ t: +T().toFixed(1), text: t.slice(0, 300) }); return; }
  if (/winUnsetModal REFUSED/.test(t)) { wmRefused.push(+T().toFixed(1)); return; }
  if (/proxy_async|abort\(|Aborted|RuntimeError/i.test(t)) aborts.push(t.slice(0, 200));
});
page.on('pageerror', (e) => aborts.push('pageerror: ' + e.message));
const c = (n) => counters.get(n) || 0;
const g = (n) => (gauges.has(n) ? gauges.get(n) : null);
const cdp = await ctx.newCDPSession(page);
const send = (m, p) => cdp.send(m, p);
const pg = () => page.evaluate(() => ({ ...window.__pg, focus: document.hasFocus(), vis: document.visibilityState })).catch(() => null);
const ring = () => page.evaluate(() => (window.gxInputWatch ? window.gxInputWatch.clicks() : [])).catch(() => []);

// ---- 1 Hz sampler (the "gauges every second" the brief asks for) ----
const samples = [];
let phase = 'boot';
let sampler = null;
function startSampler() {
  sampler = setInterval(async () => {
    const p = await pg();
    samples.push({ t: +T().toFixed(1), phase, load1: +os.loadavg()[0].toFixed(1),
      pgDown: p && p.down, pgUp: p && p.upDoc, focus: p && p.focus, vis: p && p.vis,
      sdl: c('input.sdl_left_down'), wm: c('input.wm_left_down'), used: c('input.wm_left_down_used'),
      dropSdl: c('input.sdl_left_down_dropped'), ringFull: c('input.sdl_ring_full_dropped'),
      btn: g('input.sdl_buttons'), frame: g('logic.frame'), qvis: g('gui.quit_menu_visible'), paused: g('logic.paused'),
      modal: g('gui.modal'), captor: g('gui.captor'), grab: g('gui.grab'), inputEn: g('gui.input_enabled'), active: g('engine.active') });
  }, 1000);
}

// ---- geometry + helpers ----
let box, bw, bh;
async function geometry() {
  const gg = await page.evaluate(() => { const cv = document.getElementById('canvas'); return { bw: cv.width, bh: cv.height, vh: innerHeight }; });
  box = await page.locator('#canvas').boundingBox(); bw = gg.bw; bh = gg.bh; return gg;
}
const toPage = (cv) => ({ x: Math.round(box.x + cv.x * box.width / bw), y: Math.round(box.y + cv.y * box.height / bh) });
const away = () => [Math.round(box.x + box.width * 0.25), Math.round(box.y + box.height * 0.5)];
async function key(name, code, vk) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await waitFrames(send, undefined, 3, 400);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}
async function motion(n = 6) {
  for (let i = 0; i < n; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + box.width * (0.3 + 0.4 * Math.random())), y: Math.round(box.y + box.height * (0.25 + 0.3 * Math.random())) });
    await sleep(30);
  }
}
const terrainPoint = () => ({ x: Math.round(box.x + box.width * (0.45 + 0.3 * Math.random())), y: Math.round(box.y + box.height * (0.25 + 0.3 * Math.random())) });

// Press records. verdict: LANDED when input.sdl_left_down advanced within SETTLE ms of the release;
// the final per-press fate is reconciled at the end against cumulative counters (a late batch is not a loss).
const presses = [];
const SETTLE = 4000;
async function pressRecord(kind, doPress) {
  const before = { sdl: c('input.sdl_left_down'), wm: c('input.wm_left_down'), drop: c('input.sdl_left_down_dropped'), btn: g('input.sdl_buttons'), pg: (await pg())?.down, ringN: Math.max(0, ...(await ring()).map((r) => r.n)) };
  const t = T();
  await doPress();
  await sleep(SETTLE);
  const after = { sdl: c('input.sdl_left_down'), wm: c('input.wm_left_down'), drop: c('input.sdl_left_down_dropped'), btn: g('input.sdl_buttons'), pg: (await pg())?.down };
  const rec = (await ring()).filter((r) => r.n > before.ringN).pop() || null;
  const p = { kind, t: +t.toFixed(1), phase, pgDelta: after.pg - before.pg, sdlDelta: after.sdl - before.sdl, wmDelta: after.wm - before.wm, dropDelta: after.drop - before.drop,
    btnBefore: before.btn, btnAfter: after.btn, outcome: rec && rec.outcome, load1: +os.loadavg()[0].toFixed(1) };
  p.landed = p.sdlDelta > 0;
  presses.push(p);
  return p;
}
const normalClick = () => { const p = terrainPoint(); return clickAt(send, undefined, p.x, p.y); };
// Lost-mouse-up variants: the press happens on the canvas, the release elsewhere.
async function releaseOutside() {
  const p = terrainPoint();
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x - 1, y: p.y });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await waitFrames(send, undefined, 2, 500);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: -40, y: p.y, buttons: 1 });
  await sleep(80);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: -40, y: p.y, button: 'left', clickCount: 1 });
}
let other = null;
async function releaseAfterBlur() {
  const p = terrainPoint();
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x - 1, y: p.y });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await waitFrames(send, undefined, 2, 500);
  // window blur (alt-tab) + a real background tab, then the release lands on the first page
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); document.getElementById('canvas').blur(); }).catch(() => {});
  if (!other) other = await ctx.newPage();
  await other.bringToFront().catch(() => {});
  await sleep(400);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await page.bringToFront().catch(() => {});
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); }).catch(() => {});
}

// keyboard probe: ESC must open the quit menu (gauge published AFTER the key), ESC again closes it.
const keyboard = [];
async function escProbe() {
  const seq0 = gaugeSeq.get('gui.quit_menu_visible') || 0;
  const t = T();
  await key('Escape', 'Escape', 27);
  let opened = false;
  for (let i = 0; i < 40 && !opened; i++) { await sleep(250); if ((gaugeSeq.get('gui.quit_menu_visible') || 0) > seq0 + 0 && g('gui.quit_menu_visible') === 1) opened = true; }
  const rec = { t: +t.toFixed(1), opened, lagS: +(T() - t).toFixed(1), load1: +os.loadavg()[0].toFixed(1) };
  // close it again so the match goes on (ESC toggles; fall back to the Return button)
  const seq1 = gaugeSeq.get('gui.quit_menu_visible') || 0;
  await key('Escape', 'Escape', 27);
  let closed = false;
  for (let i = 0; i < 24 && !closed; i++) { await sleep(250); if ((gaugeSeq.get('gui.quit_menu_visible') || 0) > seq1 && g('gui.quit_menu_visible') === 0) closed = true; }
  if (!closed && opened) {
    const r = toPage(centre(quitMenu, 'ButtonReturn', bw, bh));
    await clickAt(send, undefined, r.x, r.y, { approachFrom: away() });
    await sleep(2500);
    rec.closedByReturnClick = true;
  }
  rec.closed = closed;
  keyboard.push(rec);
  return rec;
}

// ---- dead-state battery: runs ONCE, the first time 3 presses in a row do not reach SDL after some did ----
const battery = [];
const sh = (a, b) => { // fraction of pixels that differ between two screenshots (python/PIL; -I: no cwd imports)
  const r = spawnSync('python3', ['-I', '-c', 'import sys,numpy as n;from PIL import Image as I;a=n.asarray(I.open(sys.argv[1]).convert("L"),dtype=int);b=n.asarray(I.open(sys.argv[2]).convert("L"),dtype=int);print(round(float((abs(a-b)>24).mean()),4))', a, b]);
  return Number(String(r.stdout).trim());
};
async function shot(name) { const f = join(OUT, `${RUN}-${name}.png`); await page.screenshot({ path: f, timeout: 20000 }).catch(() => {}); return f; }
// camera edge-scroll: park the pointer on the left edge for 3 s; the picture changes a lot only if SDL gets motion.
async function motionTest(label) {
  const mid = Math.round(box.y + box.height * 0.5);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + box.width * 0.5), y: mid }); await sleep(1200);
  const a = await shot(`${label}-a`); await sleep(1500); const b = await shot(`${label}-b`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + 2), y: mid }); await sleep(300);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + 1), y: mid }); await sleep(3000);
  const c = await shot(`${label}-c`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + box.width * 0.5), y: mid }); await sleep(500);
  return { still: sh(a, b), afterEdge: sh(b, c) };   // afterEdge >> still  => motion reached the engine
}
const stateSnap = () => page.evaluate(() => { const cv = document.getElementById('canvas'); const ae = document.activeElement;
  return { hasFocus: document.hasFocus(), active: ae ? (ae.id || ae.tagName) : null, vis: document.visibilityState, capture: [1, 2, 3].map((i) => { try { return cv.hasPointerCapture(i); } catch { return null; } }),
    lock: !!document.pointerLockElement, hops: window.gxInputWatch && window.gxInputWatch.hops(), pg: window.__pg }; }).catch((e) => ({ err: String(e) }));
async function trustedProbe(label) { const p = await pressRecord(label, normalClick); return { label, landed: p.landed, sdlDelta: p.sdlDelta, btn: p.btnAfter }; }
async function deadBattery() {
  const rec = (o) => { battery.push({ t: +T().toFixed(1), ...o }); log(`BATTERY ${JSON.stringify(o).slice(0, 300)}`); };
  rec({ step: 'start', load1: +os.loadavg()[0].toFixed(1), state: await stateSnap(), gauges: { qvis: g('gui.quit_menu_visible'), paused: g('logic.paused'), modal: g('gui.modal'), captor: g('gui.captor'), grab: g('gui.grab'), inputEn: g('gui.input_enabled'), active: g('engine.active'), btn: g('input.sdl_buttons') } });
  rec({ step: 'motion(dead)', ...(await motionTest('dead')) });
  // synthetic events the BROWSER did not originate: do they get through the SDL JS -> worker path?
  const sdl0 = c('input.sdl_left_down');
  await page.evaluate(() => { const cv = document.getElementById('canvas'); const r = cv.getBoundingClientRect();
    const mk = (t, b) => new PointerEvent(t, { bubbles: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: b, clientX: r.left + r.width * 0.55, clientY: r.top + r.height * 0.4 });
    cv.dispatchEvent(mk('pointerdown', 1)); cv.dispatchEvent(mk('pointerup', 0)); });
  await sleep(3500);
  rec({ step: 'synthetic pointerdown/up', sdlDelta: c('input.sdl_left_down') - sdl0 });
  // does SDL's own state machine still see a press? (hold it so the 1 Hz sdl_buttons gauge can sample it)
  await page.evaluate(() => { const cv = document.getElementById('canvas'); const r = cv.getBoundingClientRect();
    cv.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1, clientX: r.left + r.width * 0.55, clientY: r.top + r.height * 0.4 })); });
  let held = null; { const sq = gaugeSeq.get('input.sdl_buttons') || 0; for (let i = 0; i < 24 && held === null; i++) { await sleep(250); if ((gaugeSeq.get('input.sdl_buttons') || 0) > sq + 0) held = g('input.sdl_buttons'); } }
  await page.evaluate(() => { const cv = document.getElementById('canvas'); const r = cv.getBoundingClientRect();
    cv.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 0, clientX: r.left + r.width * 0.55, clientY: r.top + r.height * 0.4 })); });
  rec({ step: 'synthetic held press: sdl_buttons while held', held });
  await sleep(1500);
  const seq0 = gaugeSeq.get('gui.quit_menu_visible') || 0;
  await page.evaluate(() => { const t = document.activeElement || document.getElementById('canvas');
    const mk = (ty) => new KeyboardEvent(ty, { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape', keyCode: 27, which: 27 });
    t.dispatchEvent(mk('keydown')); t.dispatchEvent(mk('keyup')); });
  await sleep(3500);
  rec({ step: 'synthetic ESC', quitMenu: g('gui.quit_menu_visible'), gaugeUpdated: (gaugeSeq.get('gui.quit_menu_visible') || 0) > seq0 });
  if (g('gui.quit_menu_visible') === 1) await escProbe();
  rec({ step: 'trusted click (control)', ...(await trustedProbe('battery-trusted')) });
  const heals = [
    ['canvas.focus()', () => page.evaluate(() => document.getElementById('canvas').focus())],
    ['pointerleave+enter (synthetic) + trusted move out and in', async () => {
      await page.evaluate(() => { const cv = document.getElementById('canvas'); const ev = (t) => cv.dispatchEvent(new PointerEvent(t, { bubbles: false, pointerType: 'mouse', pointerId: 1, clientX: 5, clientY: 5 })); ev('pointerleave'); ev('pointerenter'); });
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: -20, y: -20 }); await sleep(300);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }); }],
    ['window blur + focus events', () => page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); })],
    ['background tab and back', async () => { if (!other) other = await ctx.newPage(); await other.bringToFront(); await sleep(800); await page.bringToFront(); await sleep(500); }],
    ['trusted right click', async () => { const p = terrainPoint(); await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y }); await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'right', clickCount: 1 }); await sleep(120); await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'right', clickCount: 1 }); }],
  ];
  let healedBy = null;
  for (const [name, fn] of heals) {
    await fn().catch((e) => rec({ step: `heal ${name} threw`, e: String(e).slice(0, 100) }));
    await sleep(1000);
    const r = await trustedProbe(`after ${name}`);
    rec({ step: `heal: ${name}`, ...r });
    if (r.landed) { healedBy = name; break; }
  }
  rec({ step: 'end', healedBy, state: await stateSnap(), motion: healedBy ? undefined : undefined });
  return healedBy;
}
let consecMiss = 0, everLanded = false, batteryDone = false, healedBy = null;
async function afterPress(p) {
  if (p.landed) { consecMiss = 0; everLanded = true; } else consecMiss++;
  if (!batteryDone && everLanded && consecMiss >= 3 && !process.env.NO_BATTERY) { batteryDone = true; healedBy = await deadBattery(); consecMiss = 0; }
}

// ---- boot: shell, SOLO PLAY, SKIRMISH (quiet machine), then load, then START ----
log(`RUN ${RUN}: LOAD_PCT=${LOAD_PCT} (${WORKERS} workers) THROTTLE=${THROTTLE} MODE=${MODE || '-'} DUR_S=${DUR_S}`);
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 90000 });
{
  const dl = Date.now() + BOOT_MS; let gg = null;
  while (Date.now() < dl) { gg = await geometry().catch(() => null); if (gg && gg.bh === gg.vh && gg.bw >= 1000) break; gg = null; await sleep(500); }
  if (!gg) { console.error('FAIL: never booted'); await browser.close(); process.exit(1); }
  await sleep(12000);
}
await geometry();
startSampler();
for (let i = 0; i < 10; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + 8 + i * 20), y: Math.round(box.y + box.height - 60) }); await sleep(40); }
await sleep(1500);
phase = 'menu';
const clickGadget = async (layout, name) => { const p = toPage(centre(layout, name, bw, bh)); await clickAt(send, undefined, p.x, p.y, { approachFrom: away() }); };
await clickGadget(mainMenu, 'ButtonSinglePlayer'); await sleep(3000);
await clickGadget(mainMenu, 'ButtonSkirmish'); await sleep(4000);

const frames = [];
const origOn = counters; // (frames come from the gauge stream; sample logic.frame sequence below)
let lastFrame = null; const frameWatch = setInterval(() => { const f = g('logic.frame'); if (f !== null && f !== lastFrame) { frames.push(f); lastFrame = f; } }, 250);
const fBefore = frames.length;
if (THROTTLE > 1) await send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
phase = 'load+start';
startLoad(Math.ceil((MATCH_MS / 1000 > 120 ? 120 : MATCH_MS / 1000) + DUR_S + 30));   // upper bound; we also kill it explicitly
await clickGadget(skirmishMenu, 'ButtonStart');
log('START clicked; waiting for the match (logic.frame steps backwards)');
let tMatch = null;
{
  const dl = Date.now() + MATCH_MS;
  while (Date.now() < dl) {
    const s = frames.slice(fBefore);
    const back = s.findIndex((v, i) => i > 0 && v < s[i - 1]);
    if (back >= 0 && s.length - back > 3) { tMatch = T(); break; }
    await sleep(500);
  }
}
if (tMatch === null) { stopLoad(); clearInterval(sampler); clearInterval(frameWatch); await page.screenshot({ path: join(OUT, `${RUN}-nomatch.png`) }).catch(() => {});
  const res = { run: RUN, loadPct: LOAD_PCT, throttle: THROTTLE, verdict: 'NO_MATCH', uptimeStart, upStart };
  writeFileSync(join(OUT, `${RUN}.json`), JSON.stringify(res)); console.log('RESULT ' + JSON.stringify(res)); await browser.close(); process.exit(0); }
log(`match started at ${tMatch.toFixed(0)}s (${(tMatch - samples.find((s) => s.phase === 'load+start').t).toFixed(0)} s after START)`);
await geometry();
phase = 'match';

// PEER=1: a plain extra game instance (real GPU, wasm, WebGL) that plays until it is killed. The brief's
// "other project's headless tests" are browsers, not pure CPU burners; peers reproduce that load shape.
if (process.env.PEER) { for (;;) { await motion(6); await normalClick().catch(() => {}); await sleep(2500); } }

// ---- MODE=stuck: a lost mouse-up on the SDL side, no load; do clicks recover? ----
if (MODE === 'stuck') {
  await sleep(8000);
  const before = await pressRecord('control-click', normalClick);
  log(`control click: ${JSON.stringify(before)}`);
  await page.evaluate(() => {   // SDL sees LEFT go down; the browser and the user never release it
    const cv = document.getElementById('canvas'); const r = cv.getBoundingClientRect();
    cv.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', pointerId: 1, button: 0, buttons: 1, clientX: r.left + r.width * 0.55, clientY: r.top + r.height * 0.4 }));
    window.__pg.synthDown++;
  });
  await sleep(2500);
  log(`forced SDL left-down; sdl_buttons=${g('input.sdl_buttons')}`);
  for (let i = 0; i < 5; i++) { const p = await pressRecord(`after-stuck-${i + 1}`, normalClick); log(`click ${i + 1} after forced stuck: landed=${p.landed} btn ${p.btnBefore}->${p.btnAfter} dropDelta=${p.dropDelta}`); await sleep(1500); }
  await escProbe();
}

// ---- match phase: the owner's case, first ~30 s emphasised (shorter cycle) ----
const FLOOD_MS = Number(process.env.FLOOD_MS || 1500);
let floodEvents = 0;
const tEnd = T() + (MODE === 'stuck' ? 0 : DUR_S);
let cycle = 0;
while (T() < tEnd) {
  cycle++;
  const sinceMatch = T() - tMatch;
  if (MODE === 'esc') {   // mechanism run: ESC open/close back to back (a click every 3rd cycle to see the mouse)
    await escProbe();
    if (cycle % 3 === 0) await afterPress(await pressRecord('click', normalClick));
    if (!batteryDone && !process.env.NO_BATTERY && keyboard.length >= 2 && keyboard.slice(-2).every((k) => !k.opened)) { batteryDone = true; healedBy = await deadBattery(); }
    if (T() > tEnd + 120) break;
    continue;
  }
  if (MODE === 'flood') {   // race run: a burst of page-thread pointermoves (SDL pushes each one into its event
    // queue from the BROWSER MAIN thread while the engine thread polls it), then a trusted click to see if input survived
    const n = await page.evaluate(async (ms) => { const cv = document.getElementById('canvas'); const r = cv.getBoundingClientRect();
      const end = performance.now() + ms; let i = 0;
      while (performance.now() < end) {
        for (let k = 0; k < 200; k++, i++) cv.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', pointerId: 1, buttons: 0,
          clientX: r.left + r.width * (0.3 + 0.4 * Math.random()), clientY: r.top + r.height * (0.3 + 0.3 * Math.random()) }));
        await new Promise((res) => setTimeout(res, 0));
      }
      return i; }, FLOOD_MS).catch(() => 0);
    floodEvents += n;
    await afterPress(await pressRecord('click', normalClick));
    if (cycle % 3 === 0) await escProbe();
    if (T() > tEnd + 120) break;
    continue;
  }
  if (MODE === 'clicks') {   // mechanism run: clicks only, no ESC at all, until DUR_S ends
    await motion(4);
    await afterPress(await pressRecord('click', normalClick));
    await sleep(500);
    if (T() > tEnd + 120) break;
    continue;
  }
  if (MODE === 'outside' || MODE === 'blur') {   // mechanism runs: only the lost-mouse-up shapes, back to back
    await motion(4);
    await afterPress(await pressRecord(MODE === 'outside' ? 'up-outside' : 'up-after-blur', MODE === 'outside' ? releaseOutside : releaseAfterBlur));
    await afterPress(await pressRecord('click', normalClick));
    if (cycle % 4 === 0) await escProbe();
    if (T() > tEnd + 120) break;
    continue;
  }
  await motion(6);
  await afterPress(await pressRecord('click', normalClick));
  const k = cycle % 6;
  if (k === 2) await afterPress(await pressRecord('up-outside', releaseOutside));
  else if (k === 4) await afterPress(await pressRecord('up-after-blur', releaseAfterBlur));
  if (k === 3 || sinceMatch < 30 && k === 1) await escProbe();
  if (sinceMatch >= 30) await sleep(1200);
  if (T() > tEnd + 120) break;   // a starved CDP can overrun; never hang the run
}
const tLoadOff = T();
stopLoad();
if (THROTTLE > 1) await send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
phase = 'recover';
log(`match phase done: ${presses.length} presses, ${keyboard.length} ESC probes; load stopped, recovering ${RECOVER_S}s`);
await page.bringToFront().catch(() => {});
const tRec0 = T();
const recoverProbes = [];
while (T() < tRec0 + RECOVER_S) {
  await motion(4);
  const p = await pressRecord('recover-click', normalClick);
  await afterPress(p);
  recoverProbes.push({ sinceLoadOffS: +(T() - tLoadOff).toFixed(1), landed: p.landed, btn: p.btnAfter });
  await sleep(1500);
}
await sleep(3000);
await escProbe();
if (!batteryDone && !process.env.NO_BATTERY && recoverProbes.filter((p) => p.sinceLoadOffS >= 20).length && recoverProbes.filter((p) => p.sinceLoadOffS >= 20).every((p) => !p.landed)) { batteryDone = true; healedBy = await deadBattery(); }
const motionEnd = await motionTest('end').catch(() => null);
clearInterval(sampler); clearInterval(frameWatch);
phase = 'done';

// ---- reconcile + classify ----
const finalPg = await pg();
const fin = { pgDown: finalPg.down, pgUpDoc: finalPg.upDoc, pgCancel: finalPg.cancel, sdl: c('input.sdl_left_down'), wm: c('input.wm_left_down'), used: c('input.wm_left_down_used'),
  dropSdl: c('input.sdl_left_down_dropped'), ringFull: c('input.sdl_ring_full_dropped'), btn: g('input.sdl_buttons') };
const matchPresses = presses.filter((p) => p.phase === 'match');
const lateLoss = matchPresses.filter((p) => !p.landed);          // not landed within SETTLE: TRANSIENT-or-lost, see final reconciliation
const lastN = recoverProbes.filter((p) => p.sinceLoadOffS >= 30);
// STICKY: dead >= 30 s after the load stopped, OR the dead-state battery ran and nothing it tried (focus, enter/leave, blur/focus, tab switch) revived input.
const sticky = (lastN.length >= 2 && lastN.filter((p) => p.landed).length === 0) || (batteryDone && !healedBy);
const kbMatch = keyboard.filter((k) => k.t < tLoadOff);
const verdict = sticky ? 'STICKY' : (lateLoss.length || kbMatch.some((k) => !k.opened)) ? 'TRANSIENT' : 'CLEAN';
const maxBtn = Math.max(0, ...samples.map((s) => s.btn || 0));
const first30 = matchPresses.filter((p) => p.t - tMatch < 30);
const res = { run: RUN, loadPct: LOAD_PCT, workers: WORKERS, throttle: THROTTLE, mode: MODE, verdict, uptimeStart, load1AtStart: +upStart.toFixed(1),
  load1Mean: +(samples.filter((s) => s.phase === 'match').reduce((a, s) => a + s.load1, 0) / Math.max(1, samples.filter((s) => s.phase === 'match').length)).toFixed(1),
  tMatchAfterStartS: +(tMatch - samples.find((s) => s.phase === 'load+start').t).toFixed(0),
  presses: matchPresses.length, notLanded: lateLoss.length, notLandedKinds: lateLoss.map((p) => `${p.kind}@${(p.t - tMatch).toFixed(0)}s btn${p.btnAfter} pg${p.pgDelta} sdl${p.sdlDelta} wm${p.wmDelta} drop${p.dropDelta}`),
  first30: { presses: first30.length, notLanded: first30.filter((p) => !p.landed).length },
  byKind: Object.fromEntries(['click', 'up-outside', 'up-after-blur'].map((k) => [k, { n: matchPresses.filter((p) => p.kind === k).length, notLanded: matchPresses.filter((p) => p.kind === k && !p.landed).length }])),
  esc: { probes: keyboard.length, notOpened: keyboard.filter((k) => !k.opened).length, maxLagS: Math.max(0, ...keyboard.map((k) => k.lagS)) },
  floodEvents: MODE === 'flood' ? floodEvents : undefined,
  recover: recoverProbes, maxSdlButtons: maxBtn, final: fin, deficit: fin.pgDown - fin.sdl - fin.dropSdl,
  verdicts: verdicts.filter((v) => !/mouse idle while sim runs|self-heal/.test(v.text)), wmRefused: wmRefused.length, aborts: aborts.slice(0, 3),
  clickLogsTail: clickLogs.slice(-3), battery: battery.length ? battery : undefined, healedBy, motionEnd, consoleTail: consoleRing.slice(-25) };
writeFileSync(join(OUT, `${RUN}.json`), JSON.stringify({ ...res, presses, keyboard, samples }));
console.log('RESULT ' + JSON.stringify(res));
log(`uptime end: ${execSync('uptime').toString().trim()}`);
await browser.close();
process.exit(0);
