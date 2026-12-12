// SPDX-License-Identifier: GPL-3.0-or-later
// OPEN-ITEMS §0o -- "the mouse stops doing anything mid-match" -- reproduced by the player on
// 2026-09-03 as: ESC (quit menu) -> Options -> ESC, after which the hardware cursor still moves but
// no click has any effect and clicking does not recover. This drives exactly that on a real skirmish
// and reads, after every step, the instrumentation the engine emits for it:
//   counters (one per hop a left click takes):
//     input.sdl_left_down       the browser press reached SDL3Mouse::addSDLEvent
//     input.wm_left_down        ... and GameWindowManager::winProcessMouseEvent
//     input.wm_left_down_used   ... which SWALLOWED it (a GUI window took it; the world never sees it)
//   gauges (per second, GameClient GxFrameEnd): gui.modal (0 none / 1 live / 2 DANGLING), gui.captor,
//     gui.grab, gui.kbd_focus, gui.quit_menu_visible (SelectionTranslator drops every left click
//     while set), gui.input_enabled, logic.paused, engine.active (SDL window focus).
// Two scenarios: A = the plain sequence; B = the same with a browser resize while Options is open
// (the player's capture showed a 678x1067 viewport, i.e. DevTools docking mid-menu), which runs the
// wasm-only mid-match GUI rebuild (W3DDisplay gx_rebuildHudForResolution).
// A "probe" is a left click on open terrain: expected sdl +1, wm +1, used +0 (it reached the world).
//
// Real GPU (google-chrome, ANGLE GL). Serves build/wasm-engine-release on PORT (GX_BUILD_DIR overrides).
// Usage: node web-runtime/esc-options-input-test.mjs     (shots in $OUT, default /tmp/esc-options-input)
import { spawn } from 'node:child_process';
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { parseWnd, toCanvas } from '../scripts/wnd-coords.mjs';
import { clickAt, waitFrames } from '../scripts/cdp-input.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8198);
const BUILD = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
const BOOT_MS = Number(process.env.BOOT_MS || 240000);
const MATCH_MS = Number(process.env.MATCH_MS || 180000);
const OUT = process.env.OUT || '/tmp/esc-options-input';
const SCENARIOS = (process.env.SCENARIOS || 'A,B').split(',');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (ok, msg, extra) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`); if (!ok) failures.push(msg); return ok; };

const WND = join(repo, 'build', 'asset-work', 'wnd-all', 'Window', 'Menus');
for (const f of ['MainMenu.wnd', 'SkirmishGameOptionsMenu.wnd', 'QuitMenu.wnd']) {
  if (!existsSync(join(WND, f))) { console.error(`missing ${join(WND, f)} -- extract the layouts first (ci.sh does)`); process.exit(2); }
}
const mainMenu = parseWnd(join(WND, 'MainMenu.wnd'));
const skirmishMenu = parseWnd(join(WND, 'SkirmishGameOptionsMenu.wnd'));
const quitMenu = parseWnd(join(WND, 'QuitMenu.wnd'));
const centre = (gadgets, name, bw, bh) => {
  const g = gadgets.get(name);
  if (!g) throw new Error(`gadget ${name} not in layout`);
  return toCanvas({ x: g.x + g.w / 2, y: g.y + g.h / 2, resW: g.resW, resH: g.resH }, bw, bh);
};

// --- server ---
const srv = spawn('node', [join(repo, 'scripts', 'serve-game.mjs')], {
  env: { ...process.env, PORT: String(PORT), GX_BUILD_DIR: BUILD, MAP: '' }, cwd: repo, stdio: ['ignore', 'ignore', 'pipe'],
});
let died = '';
srv.on('exit', (c) => { died = `serve-game.mjs exited early (code ${c})`; });
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch {} });
{
  let ready = false;
  for (let i = 0; i < 100 && !died; i++) { try { const r = await fetch(`http://127.0.0.1:${PORT}/`, { method: 'HEAD' }); if (r.ok || r.status === 404) { ready = true; break; } } catch {} await sleep(200); }
  if (!ready) { console.error(`FAIL: ${died || 'server never came up'}`); process.exit(1); }
}

const chromePath = existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
const browser = await chromium.launch({ headless: true, executablePath: chromePath,
  args: chromePath ? ['--use-gl=angle', `--use-angle=${process.env.GX_ANGLE || 'gl'}`, '--ignore-gpu-blocklist', '--enable-gpu', '--no-sandbox', '--disable-dev-shm-usage']
                   : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const VW = Number(process.env.VW || 1280), VH = Number(process.env.VH || 800);
const ctx = await browser.newContext({ viewport: { width: VW, height: VH }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
await page.addInitScript(() => {
  let mod;
  Object.defineProperty(window, 'Module', { configurable: true, enumerable: true, get() { return mod; }, set(v) { mod = v;
    if (v && typeof v === 'object' && !v.__gxErrWrapped) { v.__gxErrWrapped = true; const o = v.printErr;
      v.printErr = function (t) { if (/^\[gx(wm|quit)\]/.test(t)) console.log(t); if (o) o(t); }; } } });
});

// Telemetry: every [gxotel] line is an NDJSON record {seq,k,n,v}. Gauges keep their latest value,
// counters accumulate.
const gauges = new Map(), counters = new Map(), frames = [], aborts = [], gxlog = [];
page.on('console', (m) => { const t = m.text();
  if (t.startsWith('[gxotel] ')) {
    try { const r = JSON.parse(t.slice(9));
      if (r.k === 'gauge') { gauges.set(r.n, r.v); if (r.n === 'logic.frame') frames.push(r.v); }
      else if (r.k === 'counter') counters.set(r.n, (counters.get(r.n) || 0) + r.v);
    } catch {}
  } else if (/\[gxinput\]|\[gxwm\]|\[gxquit\]/.test(t)) gxlog.push(t);
  if (/proxy_async|abort\(|Aborted|RuntimeError/i.test(t)) aborts.push(t); });
page.on('pageerror', (e) => aborts.push('pageerror: ' + e.message));
const geom = () => page.evaluate(() => { const cv = document.getElementById('canvas'); return { bw: cv.width, bh: cv.height, vw: innerWidth, vh: innerHeight }; });
const rewinds = (from) => { const out = []; const s = frames.slice(from); for (let i = 1; i < s.length; i++) if (s[i] < s[i - 1]) out.push({ from: s[i - 1], to: s[i], at: from + i }); return out; };
const g = (n) => gauges.has(n) ? gauges.get(n) : '?';
const c = (n) => counters.get(n) || 0;
const state = () => `modal=${g('gui.modal')} options=${g('gui.options_open')} captor=${g('gui.captor')} grab=${g('gui.grab')} kbd=${g('gui.kbd_focus')} quitVis=${g('gui.quit_menu_visible')} inputEn=${g('gui.input_enabled')} paused=${g('logic.paused')} active=${g('engine.active')}`;

const cdp = await ctx.newCDPSession(page);
const send = (method, params) => cdp.send(method, params);
async function pressKey(key, code, vk) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await waitFrames(send, undefined, 3, 300);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await waitFrames(send, undefined, 3, 300);
}
const esc = () => pressKey('Escape', 'Escape', 27);

let box, g0, away;
async function refreshGeometry() {
  g0 = await geom();
  box = await page.locator('#canvas').boundingBox();
  away = [Math.round(box.x + box.width * 0.25), Math.round(box.y + box.height * 0.5)];
}
const toPage = (cv) => ({ x: Math.round(box.x + cv.x * box.width / g0.bw), y: Math.round(box.y + cv.y * box.height / g0.bh) });
// A left click on open terrain (above the HUD, off the menus), with the hop deltas it produced:
// the GUI must pass it to the world (sdl +1, wm +1, used +0).
async function probe(label) {
  const before = { sdl: c('input.sdl_left_down'), wm: c('input.wm_left_down'), used: c('input.wm_left_down_used') };
  const x = Math.round(box.x + box.width * 0.62), y = Math.round(box.y + box.height * 0.42);
  await clickAt(send, undefined, x, y, { approachFrom: away });
  await sleep(1500);
  const d = { sdl: c('input.sdl_left_down') - before.sdl, wm: c('input.wm_left_down') - before.wm, used: c('input.wm_left_down_used') - before.used };
  console.log(`  probe ${label}: click at (${x},${y}) -> sdl +${d.sdl}, wm +${d.wm}, used +${d.used}   [${state()}]`);
  return d;
}
async function probePair(name, label) {
  const t = await probe(label);
  check(t.sdl === 1 && t.wm === 1 && t.used === 0, `${name}: ${label}: a terrain click reaches the world (sdl 1, wm 1, used 0)`, JSON.stringify(t));
}
// POSITION check: open the ESC menu and CLICK its Return button at .wnd-derived coordinates in the
// current geometry. A hop count cannot tell a click that landed from one that landed somewhere else;
// this can -- a stale mouse->render mapping after a resize would miss the button and leave the menu up.
async function returnByClick(name) {
  await step('after ESC (menu for the click check)', esc, 2500);
  check(g('gui.quit_menu_visible') === 1, `${name}: ESC can still open the quit menu afterwards`, state());
  const ret = toPage(centre(quitMenu, 'ButtonReturn', g0.bw, g0.bh));
  await step(`after CLICK Return at (${ret.x},${ret.y})`, () => clickAt(send, undefined, ret.x, ret.y, { approachFrom: away }), 3000);
  check(g('gui.quit_menu_visible') === 0 && g('logic.paused') === 0, `${name}: the Return click LANDED (menu closed, unpaused) -- the mouse->render mapping is right in this geometry`, state());
}
async function step(label, action, settleMs, shot) {
  const f0 = frames.at(-1);
  await action();
  await sleep(settleMs);
  console.log(`  ${label.padEnd(34)} ${state()}  simFrames+${(frames.at(-1) ?? 0) - (f0 ?? 0)}`);
  if (shot) await page.screenshot({ path: join(OUT, shot) });
}

console.log(`booting the shell on :${PORT} (${BUILD})`);
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 60000 });
{
  const dl = Date.now() + BOOT_MS; let gg = null;
  while (Date.now() < dl) { gg = await geom().catch(() => null); if (gg && gg.bh === gg.vh && gg.bw >= 1000) break; gg = null; await sleep(500); }
  check(!!gg, `booted: canvas sized for the ${VW}x${VH} viewport (${gg && gg.bw}x${gg && gg.bh})`);
  if (!gg) { await browser.close(); process.exit(1); }
  await sleep(12000);
}
await refreshGeometry();
{ for (let i = 0; i < 10; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + 8 + i * 20), y: Math.round(box.y + box.height - 60) }); await sleep(40); } }
await sleep(1500);
const solo = toPage(centre(mainMenu, 'ButtonSinglePlayer', g0.bw, g0.bh));
await clickAt(send, undefined, solo.x, solo.y, { approachFrom: away });
await sleep(2000);
const skirmish = toPage(centre(mainMenu, 'ButtonSkirmish', g0.bw, g0.bh));
await clickAt(send, undefined, skirmish.x, skirmish.y, { approachFrom: away });
await sleep(3000);
const fBefore = frames.length;
const start = toPage(centre(skirmishMenu, 'ButtonStart', g0.bw, g0.bh));
await clickAt(send, undefined, start.x, start.y, { approachFrom: away });
console.log('  START clicked; waiting for the match...');
let started = null;
{ const dl = Date.now() + MATCH_MS; while (Date.now() < dl) { const rw = rewinds(fBefore); if (rw.length && frames.length - rw[0].at > 60) { started = rw[0]; break; } await sleep(2000); } }
check(!!started, 'a skirmish started through the menu', `frames=${frames.length} rewinds=${JSON.stringify(rewinds(fBefore))}`);
if (!started) { await page.screenshot({ path: join(OUT, '0-no-match.png') }); await browser.close(); process.exit(1); }
await sleep(6000);
await page.screenshot({ path: join(OUT, '0-match.png') });
console.log(`  in match.                          ${state()}`);
check(c('input.wm_left_down') > 0, 'the instrumented engine is running (menu clicks were counted at the window manager)', `wm=${c('input.wm_left_down')} sdl=${c('input.sdl_left_down')}`);

async function scenario(name, resizeWhileOptionsOpen) {
  console.log(`\n--- scenario ${name}: ESC -> Options -> ${resizeWhileOptionsOpen ? 'RESIZE -> ' : ''}ESC -> ESC -> probe ---`);
  await refreshGeometry();
  await probePair(name, 'baseline (before any menu)');

  await step('after ESC (quit menu)', esc, 2500, `${name}-1-quitmenu.png`);
  check(g('gui.quit_menu_visible') === 1, `${name}: ESC opened the quit menu (gui.quit_menu_visible = 1)`, state());

  const opt = toPage(centre(quitMenu, 'ButtonOptions', g0.bw, g0.bh));
  await step('after click Options', () => clickAt(send, undefined, opt.x, opt.y, { approachFrom: away }), 2500, `${name}-2-options.png`);
  check(g('gui.options_open') === 1, `${name}: Options is open (gui.options_open = 1)`, state());
  if (g('gui.modal') !== 1) console.log(`  note: Options is NOT modal here (gui.modal = ${g('gui.modal')}); the engine trace below says why (winSetModal refused: non-root parent)`);

  if (resizeWhileOptionsOpen) {
    await step('after resize 700x1000 (Options open)', () => page.setViewportSize({ width: 700, height: 1000 }), 5000, `${name}-3-resized.png`);
    await refreshGeometry();
    console.log(`  geometry now: backing ${g0.bw}x${g0.bh}, canvas css ${Math.round(box.width)}x${Math.round(box.height)} at (${Math.round(box.x)},${Math.round(box.y)})`);
    // The player had the quit menu AND Options open. A rebuild may recreate them at the new
    // geometry, but it must not leave the match paused, input disabled and NOTHING on screen.
    check(g('gui.quit_menu_visible') === 1, `${name}: the quit menu is still up after the resize (gui.quit_menu_visible = 1)`, state());
    check(g('gui.options_open') === 1, `${name}: Options is back on top after the resize (gui.options_open = 1)`, state());
    check(!(g('logic.paused') === 1 && g('gui.quit_menu_visible') === 0), `${name}: not the dead state "paused, no menu"`, state());
  }

  await step('after ESC (close Options)', esc, 2500, `${name}-4-after-esc.png`);
  const modalAfter = g('gui.modal');
  check(modalAfter === 0, `${name}: closing Options left no modal entry (gui.modal = 0, 2 would be a DANGLING window)`, state());

  await step('after ESC (close quit menu)', esc, 3000, `${name}-5-after-esc2.png`);
  check(g('gui.quit_menu_visible') === 0, `${name}: second ESC closed the quit menu (gui.quit_menu_visible = 0)`, state());
  check(g('logic.paused') === 0, `${name}: the game is unpaused again`, state());

  await probePair(name, 'after the sequence');
  await returnByClick(name);
  if (resizeWhileOptionsOpen) { await page.setViewportSize({ width: VW, height: VH }); await sleep(5000); await refreshGeometry(); }
}

for (const s of SCENARIOS) await scenario(s.trim(), s.trim() === 'B');

check(aborts.length === 0, 'no engine aborts / page errors', aborts.slice(0, 2).join(' | '));
writeFileSync(join(OUT, 'trace.log'), gxlog.join('\n') + '\n');
const eng = gxlog.filter((l) => /^\[gx(wm|quit)\]/.test(l));
if (eng.length) console.log(`  engine trace (${eng.length} lines, full log incl. page watchdog in ${join(OUT, 'trace.log')}):\n    ` + eng.join('\n    '));
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: ESC -> Options -> ESC input sequence — ${failures.length} failing check(s); shots in ${OUT}`);
await browser.close();
srv.kill();
process.exit(failures.length ? 1 : 0);
