// SPDX-License-Identifier: GPL-3.0-or-later
// Skirmish soak: ROUNDS skirmishes back to back in ONE page, driven only through the game's own GUI
// with real (CDP-native) mouse and keyboard input, the way a player plays several matches in a row.
// The point is accumulated state: the page, the engine worker, the GL context and the heap are never
// reset between rounds. It exists because a live player reported "the cursor moves but clicks do
// nothing" (docs/OPEN-ITEMS.md §0p, never reproduced) and an older dead-input bug (§0o) lived in
// exactly the menu <-> match transitions this walks through again and again.
//
// One round:
//   main menu -> SOLO PLAY -> SKIRMISH -> START (default settings)          [clicks at .wnd centres]
//   play MATCH_SECONDS: probe click on terrain, drag-select near the base, a move click, camera
//     scroll with the arrow keys and the screen edge, ESC -> click RETURN TO GAME, a second probe,
//     then clicking around the map until the time is up
//   ESC -> EXIT GAME -> YES in the quit confirmation -> (score screen -> MAIN MENU) -> main menu
//
// WHAT IS PROVEN, AND BY WHICH ORACLE (values from the [gxotel] telemetry stream, never arrival
// timing, never a screenshot alone; HARNESS-TRAPS.md §1):
//   * NO HANG. A background monitor watches the logic.frame gauge's VALUES. In the phases where the
//     world must tick (shell map under the main menu / setup / score screen, the unpaused match) a
//     value that has not changed for more than HANG_SECONDS is a hang, reported with the round, the
//     phase, the gui.* gauges and a screenshot. Blocking map loads publish no frames at all (§1 row
//     1), and the ESC menu PAUSES a skirmish with logic.frame frozen (measured here, 20+ s, contrary
//     to OPEN-ITEMS §0o's note that it keeps advancing), so those are not "hangs" -- each has its
//     own deadline instead (LOAD_MS / EXIT_MS / MENU_MS); a timeout names the transition.
//     Sabotage-checked: SABOTAGE=hang (page main thread blocked) fires the monitor, SABOTAGE=input
//     (canvas covered) fails the probe.
//   * EACH ROUND IS A NEW MATCH. Match start = logic.frame stepping BACKWARDS (a new TheGameLogic
//     world replaces the shell map's; the mp-lobby-n / skirmish-resize signature) and then
//     advancing; the match must cover at least MIN_LOGIC_RATIO of MATCH_SECONDS*30 logic frames.
//     Leaving it = a second backwards step (the shell map world comes back).
//   * MENU CLICKS LANDED, proven by what they cause: SKIRMISH -> the engine's own
//     "Shell::doPush ... SkirmishGameOptionsMenu.wnd" line; START -> the rewind above; ESC ->
//     gui.quit_menu_visible 1; RETURN TO GAME -> quit_menu_visible 0 and logic.paused 0; EXIT GAME
//     -> gui.modal 1 (the QuitMessageBox is modal); YES -> the rewind back to the shell world;
//     score screen MAIN MENU -> a MainMenu.wnd push.
//   * IN-MATCH INPUT IS ALIVE. Every round, twice (before and after the ESC menu), a deliberate
//     left click on open terrain must reach every hop: the page's trusted canvas pointerdown count
//     +1, input.sdl_left_down +1, input.wm_left_down +1, input.wm_left_down_used +0 (the GUI did
//     NOT swallow it, so it reached the world). Those are the engine's per-hop counters from §0o.
//   * NO DEAD-INPUT VERDICT. The page watchdog (web/game-html.mjs) prints "[gxinput] <verdict>".
//     Only "mouse idle while sim runs" (a 4 s pointer-idle report) and "self-heal" are benign;
//     anything else -- "clicks reach the page but not SDL", "... in-game input is disabled with no
//     menu up", "the GUI swallowed every click with no menu up" -- fails the run with its text.
//   * SANE STATE BACK AT THE MENU. After every return: gui.quit_menu_visible 0, gui.options_open 0,
//     gui.modal 0 (2 would be a dangling modal), gui.captor 0, gui.grab 0, logic.paused 0,
//     gui.input_enabled 1.
//   * NO CRASH. No pageerror, no abort()/RuntimeError/out-of-memory console line, no
//     "[gl] WebGL context lost" line and no #gxlost overlay (glloss-test's signals), and no
//     tel.dropped counter (a dropped telemetry record would make the hop counts unprovable).
//   * NO RUNAWAY GROWTH (trend, measured per round once back at the menu, with loose bounds):
//     renderer-process RSS and GPU-process RSS read from /proc (the wasm Memory is a FIXED 3.5 GiB
//     reservation -- INITIAL_MEMORY == maximum -- so wasmMemory.buffer.byteLength never moves and
//     RSS is what shows touched heap), a heap high-water probe (the address _malloc(16 MiB) returns
//     on the main thread, freed at once; it tracks the top of the dlmalloc arena), the page's JS heap
//     (performance.memory), and the match's mean fps (client.frames gauge: frames per ~1 s) plus
//     mean frame.client span. Fails only on pathology, round after round (>= 75% of steps and the
//     mean, needs >= 4 rounds): heap high-water > HEAP_STEP_MB/round or renderer RSS > RSS_STEP_MB/
//     round; or last-round fps below FPS_DROP x the first round's (frame time doubled), or mean
//     frame.client above CLIENT_GROWTH x the first round's. Bounds and measurements: see HEAP_STEP_MB.
//
// WHAT IT CANNOT SEE: whether a selection or move order took effect in the game (no gauge for
// selection; only that the click reached the world); GPU memory inside the driver (VRAM) beyond the
// GPU process RSS; audio; a real OS window, real fullscreen, focus loss to another app, or the BYO
// import flow (§0p's untested list); map/faction variety (default settings every round -- picking a
// map means listbox rows that are not .wnd-derivable).
//
// Real GPU (google-chrome, ANGLE GL), the same launch as esc-options-input-test.mjs.
// Usage: node web-runtime/skirmish-soak-test.mjs
//   env: ROUNDS (5) MATCH_SECONDS (60) HANG_SECONDS (20) PORT (8421) GX_BUILD_DIR
//        (build/wasm-engine-release) OUT (/tmp/skirmish-soak) BOOT_MS LOAD_MS EXIT_MS
//        SABOTAGE=input|hang (self-check) SOAK_STDERR=1 (all engine stderr into trace.log)
//        long soak: ROUNDS=30 MATCH_SECONDS=60 node web-runtime/skirmish-soak-test.mjs
import { spawn } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { parseWnd, toCanvas } from '../scripts/wnd-coords.mjs';
import { clickAt, waitFrames } from '../scripts/cdp-input.mjs';
import { loadStamp } from '../scripts/loadavg.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? Number(process.env[k]) : d);
const PORT = env('PORT', 8421);
const BUILD = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
const ROUNDS = env('ROUNDS', 5);
const MATCH_SECONDS = env('MATCH_SECONDS', 60);
const HANG_SECONDS = env('HANG_SECONDS', 20);
const BOOT_MS = env('BOOT_MS', 240000);
const LOAD_MS = env('LOAD_MS', 180000);      // START click -> match world ticking
const EXIT_MS = env('EXIT_MS', 180000);      // YES click -> back on a ticking shell world + main menu
const MENU_MS = env('MENU_MS', 20000);       // any single menu click -> its observable effect
// Bounds, chosen from measurements -- see the numbers printed by the table and the header of
// scripts/ci.sh's entry. Loose on purpose: other harnesses share the GPU/CPU.
const MIN_LOGIC_RATIO = env('MIN_LOGIC_RATIO', 0.5);  // match logic frames >= ratio * MATCH_SECONDS*30
// Growth bounds (MB per round), measured 2026-12-12 on an RTX 4080 SUPER, 5 x 60 s, three runs:
//   build/wasm-engine-release: heap high-water +206..+221/round, renderer RSS +252..+295/round
//                              (12 x 45 s: same slope, 515 -> 3077 MB of the fixed 3584 MB)
//   build/wasm-engine-merge:   heap high-water flat (~400 MB), renderer RSS +72..+96/round, of
//                              which the page JS heap is ~+55/round
//   2026-12-15: that "JS heap" growth was not the harness. performance.memory counts external
//   memory too; after a forced GC the page's JS objects are ~5 MB and flat. The growth was Web Audio
//   AudioBuffers held by Emscripten's OpenAL (AL.buffers), leaked by refused alDeleteBuffers calls
//   in the engine's audio cache (heap snapshot: 1094 of 1103 AudioBuffers retained by AL.buffers).
//   Fixed in GeneralsX; AL_STEP_MB below gates it. HEAPSNAP=1 + scripts/heapsnap-diff.mjs and
//   scripts/heapsnap-retainers.mjs are how it was found.
// HEAP_STEP_MB is the engine-owned oracle; RSS_STEP_MB is looser because RSS also carries the JS
// heap and the audio buffers.
const HEAP_STEP_MB = env('HEAP_STEP_MB', 40);
// Decoded audio held by Emscripten's OpenAL (AL.buffers): flat once the cache is warm. Before
// GeneralsX's deferred-delete fix every cache eviction of a just-played sound leaked its buffer,
// +~40 MB/round (measured 2026-12-15, 3 x 60 s: 62 -> 107 -> 150 MB; after the fix 38 -> 38 -> 38).
const AL_STEP_MB = env('AL_STEP_MB', 10);
const RSS_STEP_MB = env('RSS_STEP_MB', 150);
const FPS_DROP = env('FPS_DROP', 0.5);                // last-round fps must be >= this * first-round fps
const CLIENT_GROWTH = env('CLIENT_GROWTH', 3);        // last-round mean frame.client <= this * first-round
// SABOTAGE=input|hang: harness self-check (HARNESS-TRAPS §1, "a gate nobody has watched fail is not
// evidence"). input = cover the canvas mid-match (the probe and the round's hop reconciliation must
// fail); hang = block the page's main thread past HANG_SECONDS (the hang monitor must fire).
const SABOTAGE = process.env.SABOTAGE || '';
const OUT = process.env.OUT || '/tmp/skirmish-soak';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(0).padStart(5)}s`;
const failures = [];
const check = (ok, msg, extra) => {
  console.log(`${ts()}   ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`);
  if (!ok) failures.push(`${msg}${extra ? ' -> ' + extra : ''}`);
  return ok;
};
const log = (s) => console.log(`${ts()}  ${s}`);
log(loadStamp('start'));

// --- layouts: every click target comes from the game's own .wnd files ---
const WND = join(repo, 'build', 'asset-work', 'wnd-all', 'Window', 'Menus');
for (const f of ['MainMenu.wnd', 'SkirmishGameOptionsMenu.wnd', 'QuitMenu.wnd', 'QuitMessageBox.wnd', 'ScoreScreen.wnd']) {
  if (!existsSync(join(WND, f))) { console.error(`missing ${join(WND, f)} -- extract the layouts first (ci.sh does)`); process.exit(2); }
}
const L = {
  main: parseWnd(join(WND, 'MainMenu.wnd')),
  skirmish: parseWnd(join(WND, 'SkirmishGameOptionsMenu.wnd')),
  quit: parseWnd(join(WND, 'QuitMenu.wnd')),
  qbox: parseWnd(join(WND, 'QuitMessageBox.wnd')),
  score: parseWnd(join(WND, 'ScoreScreen.wnd')),
};
// The quit confirmation is NOT laid out where its .wnd says (HARNESS-TRAPS §2): gogoMessageBox
// (GameWindowManager.cpp) moves ButtonYes to ButtonOk's position -- "In the layout, buttonOk will be
// in the first button position" -- and keeps Yes's own size. QuitMessageBoxYesNo passes x=y=-1 and
// width=height=-1, so the parent is neither moved nor resized (unlike ExtendedMessageBox). So YES's
// rect is ButtonOk's top-left with ButtonYes's extent.
{
  const ok = L.qbox.get('ButtonOk'), yes = L.qbox.get('ButtonYes');
  L.qbox.set('ButtonYesPlaced', { ...yes, x: ok.x, y: ok.y });
}
const centre = (gadgets, name, bw, bh) => {
  const g = gadgets.get(name);
  if (!g) throw new Error(`gadget ${name} not in layout`);
  return toCanvas({ x: g.x + g.w / 2, y: g.y + g.h / 2, resW: g.resW, resH: g.resH }, bw, bh);
};

// --- server (poll our own child first; HARNESS-TRAPS §4) ---
const srv = spawn('node', [join(repo, 'scripts', 'serve-game.mjs')], {
  env: { ...process.env, PORT: String(PORT), GX_BUILD_DIR: BUILD, MAP: '', EXTRA: process.env.SOAK_EXTRA || '' }, cwd: repo, stdio: ['ignore', 'ignore', 'pipe'],
});
let died = '';
srv.on('exit', (c) => { died = `serve-game.mjs exited early (code ${c})`; });
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch {} });
{
  let ready = false;
  for (let i = 0; i < 100 && !died; i++) { try { const r = await fetch(`http://127.0.0.1:${PORT}/`, { method: 'HEAD' }); if (r.ok || r.status === 404) { ready = true; break; } } catch {} await sleep(200); }
  if (!ready || died) { console.error(`FAIL: ${died || 'server never came up'} on :${PORT}`); process.exit(1); }
}

const chromePath = existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
const browser = await chromium.launch({ headless: true, executablePath: chromePath,
  args: chromePath ? ['--use-gl=angle', `--use-angle=${process.env.GX_ANGLE || 'gl'}`, '--ignore-gpu-blocklist', '--enable-gpu', '--no-sandbox', '--disable-dev-shm-usage', '--enable-precise-memory-info']
                   : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-precise-memory-info'] });
const VW = env('VW', 1280), VH = env('VH', 800);
const ctx = await browser.newContext({ viewport: { width: VW, height: VH }, deviceScaleFactor: 1 });
// The GPU-backend banner is page chrome over the canvas; dismiss it as its own button would.
await ctx.addInitScript(() => { try { localStorage.setItem('gx-gl-hint-dismissed', '1'); } catch (e) {} });
const page = await ctx.newPage();
await page.addInitScript(() => {
  // Engine stderr -> console for the lines this harness reads: Shell::doPush (which layout the
  // shell pushed: the menu-click oracle) and the [gxwm]/[gxquit] ESC-menu traces (post-mortem).
  let mod;
  Object.defineProperty(window, 'Module', { configurable: true, enumerable: true, get() { return mod; }, set(v) { mod = v;
    if (v && typeof v === 'object' && !v.__gxErrWrapped) { v.__gxErrWrapped = true; const o = v.printErr;
      v.printErr = function (t) {
        if (/Shell::doPush\(\) called with layoutFile/.test(t)) console.log('[gxshell] ' + t);
        else if (/^\[gx(wm|quit)\]/.test(t)) console.log(t);
        else if (window.__soakAllErr) console.log('[gxerr] ' + t);
        if (o) o(t);
      }; } } });
  // Hop 0 of the click path: trusted left presses that reached the canvas (CDP-native input is
  // trusted). The page watchdog counts the same thing; this copy is readable from the harness.
  window.__soakPageClicks = 0;
  window.__soakAllErr = /soakallerr/.test(location.search);
  addEventListener('DOMContentLoaded', () => {
    const cv = document.getElementById('canvas');
    if (cv) cv.addEventListener('pointerdown', (e) => { if (e.isTrusted && e.button === 0) window.__soakPageClicks++; }, { capture: true, passive: true });
  });
});

// --- telemetry ---
// [gxotel] lines are NDJSON {seq,k,n,v|ms}. Gauges keep their latest value plus an update counter
// (so a wait can demand a value published AFTER an action, not a stale one); counters accumulate;
// spans/gauges needed for per-round stats go into the current round's accumulators.
const gauges = new Map(), gaugeSeq = new Map(), counters = new Map();
const frameLog = [];                // logic.frame values in arrival order
let lastFrameVal = null, lastAdvanceAt = Date.now();
const aborts = [], verdicts = [], glLost = [], shellPushes = [], gxtrace = [];
let acc = null;                     // per-phase stats accumulator
const newAcc = () => ({ fps: [], clientMs: [], logicMs: [] });
page.on('console', (m) => {
  const t = m.text();
  if (t.startsWith('[gxotel] ')) {
    let r; try { r = JSON.parse(t.slice(9)); } catch { return; }
    if (r.k === 'gauge') {
      gauges.set(r.n, r.v); gaugeSeq.set(r.n, (gaugeSeq.get(r.n) || 0) + 1);
      if (r.n === 'logic.frame') {
        frameLog.push(r.v);
        if (r.v !== lastFrameVal) { lastFrameVal = r.v; lastAdvanceAt = Date.now(); }
      } else if (r.n === 'client.frames' && acc) acc.fps.push(r.v);
    } else if (r.k === 'counter') counters.set(r.n, (counters.get(r.n) || 0) + (r.v || 0));
    else if (r.k === 'span' && acc) {
      if (r.n === 'frame.client') acc.clientMs.push(r.ms);
      else if (r.n === 'frame.logic') acc.logicMs.push(r.ms);
    }
    return;
  }
  if (t.startsWith('[gxshell] ')) { const m2 = t.match(/layoutFile='([^']+)'/); shellPushes.push({ at: Date.now(), file: m2 ? m2[1] : t }); return; }
  if (/^\[gx(wm|quit)\]/.test(t)) { gxtrace.push(`${ts()} ${t}`); return; }
  if (t.startsWith('[gxerr] ')) { gxtrace.push(`${ts()} ${t}`); return; }
  if (t.startsWith('[gxinput] ')) {
    verdicts.push({ at: Date.now(), phase: phase.name, round: phase.round, text: t });
    if (!/^\[gxinput\] (mouse idle while sim runs|self-heal on)/.test(t)) log(`WATCHDOG: ${t.slice(0, 400)}`);
    gxtrace.push(`${ts()} ${t}`);
    return;
  }
  if (/\[gl\].*context lost/i.test(t)) glLost.push(t);
  if (/proxy_async|abort\(|Aborted|RuntimeError|out of memory|Cannot enlarge memory/i.test(t)) aborts.push(t.slice(0, 300));
});
page.on('pageerror', (e) => aborts.push('pageerror: ' + e.message));
page.on('crash', () => aborts.push('page crashed (renderer process gone)'));
const g = (n) => (gauges.has(n) ? gauges.get(n) : '?');
const c = (n) => counters.get(n) || 0;
const state = () => `frame=${lastFrameVal} modal=${g('gui.modal')} captor=${g('gui.captor')} grab=${g('gui.grab')} quitVis=${g('gui.quit_menu_visible')} options=${g('gui.options_open')} inputEn=${g('gui.input_enabled')} paused=${g('logic.paused')} active=${g('engine.active')}`;

// --- phase + hang monitor ---
// TICKING phases must see logic.frame change at least every HANG_SECONDS. Loading phases are
// blocking loads that publish nothing; they are bounded by their own deadline instead.
const phase = { name: 'boot', round: 0, ticking: false };
let fatal = null;
function setPhase(name, ticking) { phase.name = name; phase.ticking = ticking; lastAdvanceAt = Date.now(); }
let shotN = 0;
async function shot(label) {
  const p = join(OUT, `r${String(phase.round).padStart(2, '0')}-${String(++shotN).padStart(3, '0')}-${label}.png`);
  try { await page.screenshot({ path: p, timeout: 15000 }); } catch (e) { return `(screenshot failed: ${e.message.split('\n')[0]})`; }
  return p;
}
let fatalShot = null;
async function die(msg) {
  if (fatal) return;
  fatal = msg;
  const st = state();
  const p = join(OUT, `r${String(phase.round).padStart(2, '0')}-FATAL.png`);
  failures.push(`${msg} [${st}] screenshot ${p}`);   // recorded before any await: the summary must see it
  log(`FATAL: ${msg}\n        state: ${st}\n        screenshot: ${p}`);
  fatalShot = page.screenshot({ path: p, timeout: 15000 }).catch((e) => log(`(FATAL screenshot failed: ${e.message.split('\n')[0]})`));
}
const monitor = setInterval(() => {
  if (fatal) return;
  const idle = (Date.now() - lastAdvanceAt) / 1000;
  if (phase.ticking && idle > HANG_SECONDS)
    die(`HANG: round ${phase.round}, phase "${phase.name}": logic.frame stuck at ${lastFrameVal} for ${idle.toFixed(0)} s (> HANG_SECONDS=${HANG_SECONDS})`);
  if (aborts.length) die(`CRASH: round ${phase.round}, phase "${phase.name}": ${aborts[0]}`);
  if (glLost.length) die(`WebGL context lost: round ${phase.round}, phase "${phase.name}": ${glLost[0]}`);
}, 1000);
class Fatal extends Error {}
const guard = () => { if (fatal) throw new Fatal(fatal); };
// Poll a predicate to a deadline; on timeout, name the transition.
async function until(what, pred, ms) {
  const dl = Date.now() + ms;
  while (Date.now() < dl) { guard(); if (await pred()) return true; await sleep(250); }
  guard();
  await die(`TIMEOUT: round ${phase.round}: ${what} did not happen within ${(ms / 1000).toFixed(0)} s`);
  throw new Fatal(fatal);
}
// Wait for a gauge value published AFTER this call (gauges are once per second, from GxFrameEnd).
async function gaugeBecomes(what, name, pred, ms = MENU_MS) {
  const s0 = gaugeSeq.get(name) || 0;
  return until(`${what} (${name})`, () => (gaugeSeq.get(name) || 0) > s0 && pred(gauges.get(name)), ms);
}
const rewindSince = (from) => { for (let i = Math.max(from, 1); i < frameLog.length; i++) if (frameLog[i] < frameLog[i - 1]) return i; return -1; };

// --- input ---
const cdp = await ctx.newCDPSession(page);
const send = (method, params) => cdp.send(method, params);
let box, bw, bh, away;
async function geometry() {
  const gg = await page.evaluate(() => { const cv = document.getElementById('canvas'); return { bw: cv.width, bh: cv.height }; });
  bw = gg.bw; bh = gg.bh;
  box = await page.locator('#canvas').boundingBox();
  away = [Math.round(box.x + box.width * 0.25), Math.round(box.y + box.height * 0.5)];
}
const toPage = (cv) => ({ x: Math.round(box.x + cv.x * box.width / bw), y: Math.round(box.y + cv.y * box.height / bh) });
const at = (layout, name) => toPage(centre(L[layout], name, bw, bh));
const rel = (fx, fy) => ({ x: Math.round(box.x + box.width * fx), y: Math.round(box.y + box.height * fy) });
async function click(p, opts = {}) { guard(); await clickAt(send, undefined, p.x, p.y, { approachFrom: away, ...opts }); }
async function key(keyName, code, vk, holdMs = 0) {
  guard();
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  if (holdMs) await sleep(holdMs); else await waitFrames(send, undefined, 3, 300);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await waitFrames(send, undefined, 3, 300);
}
const esc = () => key('Escape', 'Escape', 27);
async function motion(n = 10) {   // a user's mouse is never still for long; also primes menu hover
  for (let i = 0; i < n; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + 8 + i * 20), y: Math.round(box.y + box.height - 60) }); await sleep(40); }
}
async function dragSelect(a, b) {
  guard();
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
  await waitFrames(send, undefined, 2, 300);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(a.x + (b.x - a.x) * i / 8), y: Math.round(a.y + (b.y - a.y) * i / 8), button: 'left', buttons: 1 });
    await waitFrames(send, undefined, 1, 200);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 });
  await waitFrames(send, undefined, 2, 300);
}
// A deliberate click on open terrain, with the per-hop deltas. Page pointerdown, SDL and the window
// manager must each see it once, and the GUI must NOT have used it (so it went to the world).
const pageClicks = () => page.evaluate(() => window.__soakPageClicks);
const hopTotals = async () => ({ page: await pageClicks(), sdl: c('input.sdl_left_down'), wm: c('input.wm_left_down') });
async function probe(label) {
  const before = { page: await pageClicks(), sdl: c('input.sdl_left_down'), wm: c('input.wm_left_down'), used: c('input.wm_left_down_used') };
  const p = rel(0.62, 0.42);
  await click(p);
  // Counters are batched at ~1 Hz; poll for the VALUES to arrive (late, not wrong).
  let d = {};
  const dl = Date.now() + 6000;
  while (Date.now() < dl) {
    d = { page: (await pageClicks()) - before.page, sdl: c('input.sdl_left_down') - before.sdl, wm: c('input.wm_left_down') - before.wm, used: c('input.wm_left_down_used') - before.used };
    if (d.sdl >= 1 && d.wm >= 1) { await sleep(1200); d.used = c('input.wm_left_down_used') - before.used; break; }
    await sleep(250);
  }
  const ok = d.page === 1 && d.sdl === 1 && d.wm === 1 && d.used === 0;
  check(ok, `round ${phase.round}: in-match click "${label}" at (${p.x},${p.y}) reached every hop (page 1, sdl 1, wm 1, used 0)`, `${JSON.stringify(d)} [${state()}]`);
  return ok;
}

// --- resource sampling ---
function procTree(rootPid) {
  const kids = new Map();
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try { const st = readFileSync(`/proc/${d}/stat`, 'utf8'); const pp = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]); if (!kids.has(pp)) kids.set(pp, []); kids.get(pp).push(Number(d)); } catch {}
  }
  const out = []; const q = [rootPid];
  while (q.length) { const p = q.shift(); out.push(p); for (const k of kids.get(p) || []) q.push(k); }
  return out;
}
function rssByType() {
  // Chrome is a child of this node process (Playwright launches it), so walk our own subtree.
  const res = { renderer: 0, gpu: 0 };
  for (const pid of procTree(process.pid)) {
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      const rss = Number((readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/) || [])[1] || 0) / 1024;
      if (/--type=renderer/.test(cmd) && !/--extension-process/.test(cmd)) res.renderer = Math.max(res.renderer, rss);
      else if (/--type=gpu-process/.test(cmd)) res.gpu += rss;
    } catch {}
  }
  return res;
}
// HEAPSNAP=1: write a page heap snapshot (after a full GC) to OUT/heap-<label>.heapsnapshot at every
// sample, for scripts/heapsnap-diff.mjs. Always: jsGcMB = the page's JS heap after a forced full GC,
// which (unlike usedJSHeapSize alone) separates retained objects from garbage not yet collected.
async function heapSnapshot(label) {
  const chunks = [];
  const onChunk = (e) => chunks.push(e.chunk);
  cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk);
  try { await send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }); }
  finally { cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk); }
  const f = join(OUT, `heap-${label}.heapsnapshot`);
  writeFileSync(f, chunks.join(''));
  return f;
}
// MEMDUMP=1: a detailed Chrome memory-infra dump at every sample (the same data as about:tracing's
// memory view): per process, resident set and the size each allocator owns (malloc, partition_alloc,
// v8, blink_gc, gpu, skia, cc, ...). Written to OUT/memdump-<label>.json as
// { <process label>: { rssMB, alloc: { <allocator>: MB } } }, and the processes' top allocators are
// logged. Also the renderer's resident memory by mapping (smaps): the wasm Memory is its own
// multi-GB mapping, so its touched pages (which never return to the OS) are separated from the rest.
// Found with it 2026-12-16 (OPEN-ITEMS §AUD): the round 1-3 RSS rise is the wasm heap's touched
// high-water, then flat.
let browserCdp = null;
async function memDump(label) {
  if (!browserCdp) browserCdp = await browser.newBrowserCDPSession();
  const events = [];
  const onData = (e) => events.push(...e.value);
  browserCdp.on('Tracing.dataCollected', onData);
  const done = new Promise((r) => browserCdp.once('Tracing.tracingComplete', r));
  await browserCdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { recordMode: 'recordAsMuchAsPossible',
    includedCategories: ['disabled-by-default-memory-infra'], excludedCategories: ['*'], memoryDumpConfig: { triggers: [] } } });
  const r = await browserCdp.send('Tracing.requestMemoryDump', { deterministic: true, levelOfDetail: 'detailed' });
  await browserCdp.send('Tracing.end');
  await done;
  browserCdp.off('Tracing.dataCollected', onData);
  const names = {};
  for (const e of events) if (e.ph === 'M' && e.name === 'process_name') names[e.pid] = e.args.name;
  const out = {};
  const hexMB = (v) => (v == null ? 0 : Number(BigInt('0x' + String(v).replace(/^0x/, ''))) / 1048576);
  for (const e of events) {
    if (e.ph !== 'v' || !e.args || !e.args.dumps) continue;
    const d = e.args.dumps, key = `${names[e.pid] || 'pid'}:${e.pid}`;
    const o = out[key] || (out[key] = { rssMB: 0, alloc: {} });
    if (d.process_totals) o.rssMB = Math.max(o.rssMB, hexMB(d.process_totals.resident_set_bytes));
    for (const [n, a] of Object.entries(d.allocators || {})) {
      const depth = n.split('/').length;
      if (depth > 3 || !a.attrs || !a.attrs.size) continue;
      o.alloc[n] = Math.max(o.alloc[n] || 0, hexMB(a.attrs.size.value));
    }
  }
  // The renderer's resident memory by mapping (/proc/<pid>/smaps): the wasm Memory is one mapping of
  // several GB (the reservation), so its touched pages are separated from everything else.
  let rpid = null, rbest = 0;
  for (const pid of procTree(process.pid)) {
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      const rss = Number((readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/) || [])[1] || 0);
      if (/--type=renderer/.test(cmd) && rss > rbest) { rbest = rss; rpid = pid; }
    } catch {}
  }
  if (rpid) {
    const maps = []; let cur = null;
    for (const line of readFileSync(`/proc/${rpid}/smaps`, 'utf8').split('\n')) {
      const h = /^([0-9a-f]+)-([0-9a-f]+) \S+ \S+ \S+ \S+\s*(.*)$/.exec(line);
      if (h) { cur = { sizeMB: Number(BigInt('0x' + h[2]) - BigInt('0x' + h[1])) / 1048576, path: h[3] || '[anon]', rssMB: 0 }; maps.push(cur); continue; }
      const r = /^Rss:\s+(\d+) kB/.exec(line); if (r && cur) cur.rssMB = Number(r[1]) / 1024;
    }
    const huge = maps.filter((m) => m.sizeMB >= 1024);
    const sum = (a) => a.reduce((t, m) => t + m.rssMB, 0);
    out.rendererSmaps = { hugeMappings: huge.map((m) => ({ sizeMB: Math.round(m.sizeMB), rssMB: +m.rssMB.toFixed(1), path: m.path })),
      hugeRssMB: +sum(huge).toFixed(1), restRssMB: +(sum(maps) - sum(huge)).toFixed(1),
      top: maps.filter((m) => m.sizeMB < 1024).sort((x, y) => y.rssMB - x.rssMB).slice(0, 8).map((m) => ({ sizeMB: +m.sizeMB.toFixed(1), rssMB: +m.rssMB.toFixed(1), path: m.path })) };
    log(`smaps ${label} renderer: mappings >= 1 GB ${out.rendererSmaps.hugeRssMB.toFixed(0)} MB resident ` +
      `(${huge.map((m) => `${(m.sizeMB / 1024).toFixed(1)} GB: ${m.rssMB.toFixed(0)}`).join(', ')}); everything else ${out.rendererSmaps.restRssMB.toFixed(0)} MB`);
  }
  writeFileSync(join(OUT, `memdump-${label}.json`), JSON.stringify(out, null, 1));
  for (const [k, o] of Object.entries(out)) {
    if (!o.alloc) continue;   // (the rendererSmaps entry)
    const top = Object.entries(o.alloc).filter(([n]) => !n.includes('/')).sort((x, y) => y[1] - x[1]);
    const total = top.reduce((t, [, v]) => t + v, 0);
    if (total < 100) continue;
    log(`memdump ${label} ${k}: tracked ${total.toFixed(0)} MB; ${top.slice(0, 8).map(([n, v]) => `${n} ${v.toFixed(1)}`).join(', ')}${r.success ? '' : ' (dump not successful)'}`);
  }
}

async function sampleMemory(label = 'x') {
  if (process.env.MEMDUMP) { try { await memDump(label); } catch (e) { log(`memdump failed: ${e.message}`); } }
  let jsGc = null;
  try { await send('HeapProfiler.collectGarbage'); jsGc = (await send('Runtime.getHeapUsage')).usedSize; } catch {}
  if (process.env.HEAPSNAP) { try { log(`heap snapshot: ${await heapSnapshot(label)}`); } catch (e) { log(`heap snapshot failed: ${e.message}`); } }
  const rss = rssByType();
  const pg = await page.evaluate(async () => {
    const o = { js: null, heapTop: null, wasmBytes: null };
    try { if (performance.memory) o.js = performance.memory.usedJSHeapSize; } catch {}
    try { if (typeof wasmMemory !== 'undefined') o.wasmBytes = wasmMemory.buffer.byteLength; } catch {}
    // Heap high-water probe: where a 16 MiB block lands is (absent a 16 MiB free hole) the top of
    // the in-use arena. malloc is thread-safe in this pthreads build and is freed immediately.
    // Per-context breakdown (window vs each pthread worker); needs cross-origin isolation, which this
    // page has. Bytes per scope, summed over its entries.
    if (performance.measureUserAgentSpecificMemory) {
      try {
        const m = await Promise.race([performance.measureUserAgentSpecificMemory(), new Promise((r) => setTimeout(() => r(null), 30000))]);
        if (m) {
          const by = {};
          for (const e of m.breakdown) {
            const scope = (e.attribution[0] && e.attribution[0].scope) || (e.types.join('+') || 'shared/other');
            by[scope] = (by[scope] || 0) + e.bytes;
          }
          o.uasm = { total: m.bytes, by };
        }
      } catch (e) { o.uasmErr = String(e); }
    }
    // Emscripten OpenAL state (AL is a page global; AL calls are proxied to this thread): live
    // buffers, how many are still attached to a source (refCount > 0, so alDeleteBuffers refuses
    // them), live sources, and the MB of decoded PCM the buffers hold.
    try {
      if (typeof AL !== 'undefined' && AL.buffers) {
        let n = 0, refd = 0, bytes = 0, srcs = 0;
        for (const k in AL.buffers) { const b = AL.buffers[k]; if (!b || !+k) continue; n++; if (b.refCount) refd++; if (b.audioBuf) bytes += b.audioBuf.length * b.audioBuf.numberOfChannels * 4; }
        for (const id in AL.contexts) { const c = AL.contexts[id]; if (c && c.sources) srcs += Object.keys(c.sources).length; }
        o.al = { buffers: n, attached: refd, sources: srcs, pcmMB: bytes / 1048576 };
      }
    } catch (e) { o.al = { err: String(e) }; }
    try { if (typeof _malloc === 'function') { const p = _malloc(16 << 20); if (p) { o.heapTop = p >>> 0; _free(p); } } } catch (e) { o.heapErr = String(e); }
    return o;
  });
  if (pg.al) log(`OpenAL: ${JSON.stringify(pg.al)}`);
  if (pg.uasm) log(`memory by context: total ${(pg.uasm.total / 1048576).toFixed(1)} MB; ${Object.entries(pg.uasm.by).map(([k, v]) => `${k} ${(v / 1048576).toFixed(1)}`).join(', ')}`);
  else if (pg.uasmErr) log(`measureUserAgentSpecificMemory failed: ${pg.uasmErr}`);
  return { alPcmMB: pg.al && pg.al.pcmMB != null ? pg.al.pcmMB : null, alBuffers: pg.al ? pg.al.buffers : null, jsGcMB: jsGc != null ? jsGc / 1048576 : null, rendererMB: rss.renderer, gpuMB: rss.gpu, jsMB: pg.js != null ? pg.js / 1048576 : null, heapTopMB: pg.heapTop != null ? pg.heapTop / 1048576 : null, wasmMB: pg.wasmBytes != null ? pg.wasmBytes / 1048576 : null, heapErr: pg.heapErr };
}
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);

// From the main menu: SOLO PLAY opens its flyout in place, SKIRMISH pushes the setup screen. The push
// line is the proof both clicks landed -- and that the menu we clicked on WAS the main menu.
async function openSkirmishSetup(what) {
  await geometry();
  await motion();
  await sleep(800);
  const pushMark = shellPushes.length;
  await click(at('main', 'ButtonSinglePlayer'));
  await sleep(1500);
  await click(at('main', 'ButtonSkirmish'));
  await until(`${what} (SkirmishGameOptionsMenu.wnd pushed)`, () => shellPushes.slice(pushMark).some((p) => /SkirmishGameOptionsMenu\.wnd/.test(p.file)), MENU_MS);
}

// ===================================================================================== boot
log(`booting the shell on :${PORT} (${BUILD}); ROUNDS=${ROUNDS} MATCH_SECONDS=${MATCH_SECONDS} HANG_SECONDS=${HANG_SECONDS}; shots in ${OUT}`);
const rows = [];
let exitCode = 0;
try {
  await page.goto(`http://127.0.0.1:${PORT}/${process.env.SOAK_STDERR ? '?soakallerr' : ''}`, { waitUntil: 'load', timeout: 60000 });
  setPhase('boot (loading)', false);
  await until('boot: canvas sized for the viewport', async () => {
    const gg = await page.evaluate(() => { const cv = document.getElementById('canvas'); return cv ? { bw: cv.width, bh: cv.height } : null; }).catch(() => null);
    return gg && gg.bh === VH && gg.bw >= 1000;
  }, BOOT_MS);
  await until('boot: the shell map world is ticking (logic.frame advancing)', () => frameLog.length > 60, BOOT_MS);
  await until('boot: MainMenu.wnd pushed', () => shellPushes.some((p) => /MainMenu\.wnd/.test(p.file)), BOOT_MS);
  setPhase('shell (main menu)', true);
  await sleep(8000);   // let the menu's reveal finish
  await geometry();
  log(`booted: backing ${bw}x${bh}, canvas css ${Math.round(box.width)}x${Math.round(box.height)}; ${state()}`);
  const mem0 = await sampleMemory('r0');
  log(`baseline at the menu: renderer RSS ${mem0.rendererMB.toFixed(0)} MB, GPU RSS ${mem0.gpuMB.toFixed(0)} MB, heap top ${mem0.heapTopMB?.toFixed(0)} MB, JS ${mem0.jsMB?.toFixed(1)} MB (after GC ${mem0.jsGcMB?.toFixed(1)} MB), wasm Memory ${mem0.wasmMB} MB${mem0.heapErr ? ' heapErr=' + mem0.heapErr : ''}`);
  rows.push({ round: 0, ...mem0 });

  for (let r = 1; r <= ROUNDS; r++) {
    phase.round = r;
    const row = { round: r };
    const rt0 = Date.now();
    const hop0 = await hopTotals();
    log(`===== round ${r}/${ROUNDS} =====`);

    // --- main menu -> SOLO PLAY -> SKIRMISH ---
    await openSkirmishSetup(r === 1 ? 'main menu (after boot) -> SOLO PLAY -> SKIRMISH' : `main menu (after round ${r - 1}'s MAIN MENU click) -> SOLO PLAY -> SKIRMISH`);
    setPhase('skirmish setup', true);
    await sleep(2500);
    if (r === 1) await shot('setup');

    // --- START -> new match world ---
    const fMark = frameLog.length;
    await click(at('skirmish', 'ButtonStart'));
    const loadT0 = Date.now();
    setPhase('loading match', false);
    await until('START -> match world (logic.frame rewinds, then advances 60+)', () => { const i = rewindSince(fMark); return i >= 0 && frameLog.length - i > 60; }, LOAD_MS);
    const ri = rewindSince(fMark);
    row.loadS = (Date.now() - loadT0) / 1000;
    row.startFrame = frameLog[ri];
    setPhase('in match', true);
    acc = newAcc();
    const matchT0 = Date.now();
    log(`match started: logic.frame ${frameLog[ri - 1]} -> ${frameLog[ri]} (a new world); load ${row.loadS.toFixed(1)} s`);
    check(frameLog[ri] < 300, `round ${r}: START gave a NEW match (logic.frame reset to ${frameLog[ri]})`);
    await sleep(4000);
    await geometry();
    await shot('match');
    row.heapInMatchMB = (await sampleMemory()).heapTopMB;

    // --- play ---
    const playUntil = matchT0 + MATCH_SECONDS * 1000;
    await probe('first terrain click');
    await dragSelect(rel(0.38, 0.30), rel(0.62, 0.58));                 // box-select around the base (screen centre)
    await click(rel(0.55, 0.35));                                       // move order / click
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rel(0.5, 0.5).x, y: rel(0.5, 0.5).y, button: 'right', clickCount: 1 });   // right click: deselect
    await waitFrames(send, undefined, 2, 300);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rel(0.5, 0.5).x, y: rel(0.5, 0.5).y, button: 'right', clickCount: 1 });
    await key('ArrowRight', 'ArrowRight', 39, 900);                     // camera scroll, keys
    await key('ArrowLeft', 'ArrowLeft', 37, 900);
    await key('ArrowUp', 'ArrowUp', 38, 600);
    await key('ArrowDown', 'ArrowDown', 40, 600);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + box.width - 1), y: Math.round(box.y + box.height * 0.4) });  // edge scroll
    await sleep(1200);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + 1), y: Math.round(box.y + box.height * 0.4) });
    await sleep(1200);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: away[0], y: away[1] });

    // ESC menu mid-match, closed by clicking RETURN TO GAME.
    // The quit menu PAUSES a skirmish and logic.frame then stops (measured: frozen for 20+ s while
    // the menu stayed up), so the menu is a non-ticking phase bounded by its click deadlines.
    setPhase('ESC menu (paused)', false);
    await esc();
    await gaugeBecomes('ESC -> quit menu up', 'gui.quit_menu_visible', (v) => v === 1);
    await shot('escmenu');
    await click(at('quit', 'ButtonReturn'));
    await gaugeBecomes('RETURN TO GAME -> quit menu closed', 'gui.quit_menu_visible', (v) => v === 0);
    await gaugeBecomes('RETURN TO GAME -> match unpaused', 'logic.paused', (v) => v === 0);
    setPhase('in match', true);
    if (SABOTAGE === 'input' && r === 1) {   // self-check: something covers the canvas -> clicks die
      log('SABOTAGE=input: canvas pointer-events:none before the second probe');
      await page.evaluate(() => { document.getElementById('canvas').style.pointerEvents = 'none'; });
    }
    if (SABOTAGE === 'hang' && r === 1) {    // self-check: the page's main thread stops (no telemetry arrives)
      log(`SABOTAGE=hang: blocking the page main thread for ${HANG_SECONDS + 10} s`);
      page.evaluate((ms) => { const e = Date.now() + ms; while (Date.now() < e) {} }, (HANG_SECONDS + 10) * 1000).catch(() => {});
      await sleep((HANG_SECONDS + 12) * 1000);
    }
    await probe('terrain click after the ESC menu');

    // Click around until the time is up: selections, orders, the odd camera nudge.
    let k = 0;
    const spots = [[0.45, 0.40], [0.58, 0.48], [0.40, 0.55], [0.66, 0.33], [0.50, 0.50], [0.35, 0.38]];
    while (Date.now() < playUntil) {
      guard();
      const [fx, fy] = spots[k % spots.length];
      if (k % 3 === 2) await dragSelect(rel(fx - 0.06, fy - 0.06), rel(fx + 0.06, fy + 0.06));
      else await click(rel(fx, fy));
      if (k % 4 === 3) await key(k % 8 === 3 ? 'ArrowRight' : 'ArrowLeft', k % 8 === 3 ? 'ArrowRight' : 'ArrowLeft', k % 8 === 3 ? 39 : 37, 400);
      k++;
      await sleep(1500);
    }
    const fEnd = lastFrameVal;
    row.matchFrames = fEnd - row.startFrame;
    row.fps = mean(acc.fps); row.clientMs = mean(acc.clientMs); row.logicMs = mean(acc.logicMs);
    row.logicRate = row.matchFrames / ((Date.now() - matchT0) / 1000);
    acc = null;
    check(row.matchFrames >= MIN_LOGIC_RATIO * MATCH_SECONDS * 30,
      `round ${r}: the match simulated ${row.matchFrames} logic frames in ${MATCH_SECONDS} s (>= ${MIN_LOGIC_RATIO} x ${MATCH_SECONDS * 30}); ${row.logicRate.toFixed(1)} frames/s`);
    await shot('match-end');

    // --- leave: ESC -> EXIT GAME -> YES ---
    setPhase('ESC menu -> EXIT (paused)', false);
    await esc();
    await gaugeBecomes('ESC -> quit menu up (to exit)', 'gui.quit_menu_visible', (v) => v === 1);
    await click(at('quit', 'ButtonExit'));
    await gaugeBecomes('EXIT GAME -> quit confirmation (a modal message box)', 'gui.modal', (v) => v === 1);
    await shot('confirm');
    const pushExit = shellPushes.length;
    const exitT0 = Date.now();
    await click(at('qbox', 'ButtonYesPlaced'));
    setPhase('leaving match', false);
    // Measured flow (Release, skirmish): YES -> the match is reset and ScoreScreen.wnd is pushed;
    // its EXIT button (ButtonOk) pops back to the SKIRMISH setup screen AND loads the shell map
    // (a logic.frame rewind); that screen's MAIN MENU (ButtonBack) pops to the main menu. Pops
    // print nothing, so MAIN MENU is proven one step later: the next SOLO PLAY -> SKIRMISH click
    // pair can only push SkirmishGameOptionsMenu.wnd from the main menu (on the setup screen the
    // same pixels are the map preview and SELECT MAP).
    await until('YES -> ScoreScreen.wnd pushed (the match ended)', () => shellPushes.slice(pushExit).some((p) => /ScoreScreen\.wnd/.test(p.file)), EXIT_MS);
    setPhase('score screen', true);
    await sleep(3000);
    await geometry();
    await shot('score');
    const fScore = frameLog.length;
    await click(at('score', 'ButtonOk'));
    setPhase('loading shell map', false);
    await until('score screen EXIT -> the shell map world loads (logic.frame rewinds, then advances 60+)', () => { const i = rewindSince(fScore); return i >= 0 && frameLog.length - i > 60; }, EXIT_MS);
    setPhase('skirmish setup (after the match)', true);
    await sleep(2000);
    await click(at('skirmish', 'ButtonBack'));
    row.exitS = (Date.now() - exitT0) / 1000;
    setPhase('shell (main menu)', true);
    await sleep(4000);
    log(`left the match in ${row.exitS.toFixed(1)} s (YES -> score screen -> EXIT -> setup -> MAIN MENU)`);

    // --- every left press of the round reached SDL and the window manager (values, settled) ---
    {
      let d;
      const dl = Date.now() + 10000;
      do { await sleep(500); const h = await hopTotals(); d = { page: h.page - hop0.page, sdl: h.sdl - hop0.sdl, wm: h.wm - hop0.wm }; } while (Date.now() < dl && !(d.page === d.sdl && d.sdl === d.wm));
      row.clicks = d.page; row.lost = d.page - d.sdl;
      check(d.page > 0 && d.page === d.sdl && d.sdl === d.wm, `round ${r}: all ${d.page} left presses of the round reached SDL and the window manager (page = sdl = wm)`, JSON.stringify(d));
    }

    // --- dead-state gauges, fresh values ---
    await gaugeBecomes('fresh GUI gauges at the menu', 'gui.modal', () => true);
    const sane = { 'gui.quit_menu_visible': 0, 'gui.options_open': 0, 'gui.modal': 0, 'gui.captor': 0, 'gui.grab': 0, 'logic.paused': 0, 'gui.input_enabled': 1 };
    const bad = Object.entries(sane).filter(([n, v]) => g(n) !== v).map(([n, v]) => `${n}=${g(n)} (want ${v})`);
    check(bad.length === 0, `round ${r}: back at the menu with sane input state (no menu/modal/captor left over, unpaused, input enabled)`, bad.join(', '));
    Object.assign(row, await sampleMemory(`r${r}`));
    row.wallS = (Date.now() - rt0) / 1000;
    await shot('menu');
    log(`round ${r} done in ${row.wallS.toFixed(0)} s: fps ${row.fps.toFixed(1)}, frame.client ${row.clientMs.toFixed(2)} ms, renderer RSS ${row.rendererMB.toFixed(0)} MB, GPU RSS ${row.gpuMB.toFixed(0)} MB, heap top ${row.heapTopMB?.toFixed(0)} MB, JS ${row.jsMB?.toFixed(1)} MB (after GC ${row.jsGcMB?.toFixed(1)} MB)`);
    rows.push(row);
  }
  // The last round's MAIN MENU click has no next round to prove it; do the same click pair once
  // more, then back out.
  if (rows.length - 1 === ROUNDS) {
    phase.round = ROUNDS;
    await openSkirmishSetup(`main menu (after round ${ROUNDS}'s MAIN MENU click) -> SOLO PLAY -> SKIRMISH`);
    check(true, `round ${ROUNDS}: the last MAIN MENU click landed on the main menu (SOLO PLAY -> SKIRMISH pushed the setup screen again)`);
    await sleep(2000);
    await click(at('skirmish', 'ButtonBack'));
    await sleep(3000);
  }
} catch (e) {
  if (!(e instanceof Fatal)) { failures.push(`harness error: ${e.stack || e}`); log(`harness error: ${e.stack || e}`); }
}
clearInterval(monitor);
if (fatalShot) await fatalShot;

// --- verdicts, crash signals, telemetry loss ---
// "clicks reach the page but not SDL" compares page presses counted the instant they happen with SDL
// presses read out of the telemetry buffer, which the engine drains at 1 Hz, inside a 2 s window --
// a timing oracle over a batched channel (HARNESS-TRAPS §1). Measured here: it fired with
// {page:2, sdl:0} while the same round's settled VALUES showed every press reaching SDL and the
// window manager. So that one verdict is a failure only if the per-round reconciliation (page = sdl
// = wm, read after the counters settle) also lost a press, or a round never got reconciled;
// otherwise it is reported as a watchdog false positive. The other two verdicts are state-based and
// always fail.
const fmtV = (v) => `round ${v.round} "${v.phase}": ${v.text.slice(0, 300)}`;
const nonBenign = verdicts.filter((v) => !/^\[gxinput\] (mouse idle while sim runs|self-heal on)/.test(v.text));
const reconciled = rows.filter((w) => w.round > 0);
const pressLost = reconciled.some((w) => w.lost !== 0) || reconciled.length < Math.max(...nonBenign.map((v) => v.round), 0);
const timingOnly = nonBenign.filter((v) => /clicks reach the page but not SDL/.test(v.text) && !pressLost);
const badVerdicts = nonBenign.filter((v) => !timingOnly.includes(v));
check(badVerdicts.length === 0, `no dead-input verdict from the page watchdog (${verdicts.length} [gxinput] lines)`, badVerdicts.slice(0, 3).map(fmtV).join(' | '));
if (timingOnly.length) {
  console.log(`  NOTE: the page watchdog printed ${timingOnly.length} "clicks reach the page but not SDL" verdict(s), but every round's settled hop counts`);
  console.log(`        show no lost press (page = sdl = wm) -- a watchdog false positive from reading 1 Hz-batched counters in a 2 s window:`);
  for (const v of timingOnly) console.log(`        ${fmtV(v)}`);
}
let lostOverlay = false;
try { lostOverlay = !!(await page.$('#gxlost')); } catch {}
check(!lostOverlay && glLost.length === 0, 'no WebGL context loss (no "[gl] ... context lost" line, no #gxlost overlay)', glLost[0]);
check(aborts.length === 0, 'no pageerror / abort / RuntimeError / out-of-memory', aborts.slice(0, 3).join(' | '));
check(!c('tel.dropped'), 'telemetry ring dropped nothing (tel.dropped absent) -- the hop counts are complete', `tel.dropped=${c('tel.dropped')}`);

// --- growth table + pathology bounds ---
const f1 = (x, d = 0) => (x == null || Number.isNaN(x) ? '-' : x.toFixed(d));
console.log('\n round | load s | exit s | match frames | logic f/s |  fps  | client ms | presses (lost) | renderer RSS MB | GPU RSS MB | heap top MB (in match) | JS MB | round s');
for (const w of rows) {
  console.log(` ${String(w.round).padStart(5)} | ${f1(w.loadS, 1).padStart(6)} | ${f1(w.exitS, 1).padStart(6)} | ${f1(w.matchFrames).padStart(12)} | ${f1(w.logicRate, 1).padStart(9)} | ${f1(w.fps, 1).padStart(5)} | ${f1(w.clientMs, 2).padStart(9)} | ${(w.clicks == null ? '-' : `${w.clicks} (${w.lost})`).padStart(14)} | ${f1(w.rendererMB).padStart(15)} | ${f1(w.gpuMB).padStart(10)} | ${`${f1(w.heapTopMB)} (${f1(w.heapInMatchMB)})`.padStart(22)} | ${f1(w.jsMB, 1).padStart(5)} | ${f1(w.wallS).padStart(7)}`);
}
const played = rows.filter((w) => w.round > 0 && w.fps != null);
// Round 0 (the boot menu) is excluded: the first match loads and keeps caches the shell never needs.
// "Grows every round" is judged as: at least 75% of the round-to-round steps exceed the bound AND the
// mean step does too. Not literally every step, because the heap probe can land in a freed hole for
// one round (measured once in 12 rounds: +16 MB between two +211 MB steps).
function growth(label, vals, bound) {
  if (vals.length < 4) { console.log(`  (${label} trend: ${vals.length} round samples -- a growth verdict needs ROUNDS >= 4)`); return null; }
  const steps = vals.slice(1).map((x, i) => x - vals[i]);
  const over = steps.filter((st) => st > bound).length;
  const per = mean(steps);
  check(!(over >= 0.75 * steps.length && per > bound),
    `${label} does not grow by > ${bound} MB per round, round after round (steps: ${steps.map((st) => st.toFixed(0)).join(', ')} MB; mean ${per.toFixed(0)})`);
  return per;
}
growth('OpenAL decoded audio (AL.buffers)', rows.filter((w) => w.round > 0 && w.alPcmMB != null).map((w) => w.alPcmMB), AL_STEP_MB);
growth('renderer RSS', rows.filter((w) => w.round > 0 && w.rendererMB > 0).map((w) => w.rendererMB), RSS_STEP_MB);
{
  const tops = rows.filter((w) => w.round > 0 && w.heapTopMB != null).map((w) => w.heapTopMB);
  const per = growth('heap high-water', tops, HEAP_STEP_MB);
  const wasm = rows.find((w) => w.wasmMB)?.wasmMB;
  if (wasm && per > 1) console.log(`  heap high-water rises ~${per.toFixed(0)} MB/round; at that rate the fixed ${wasm} MB wasm Memory is exhausted after ~${Math.floor((wasm - tops.at(-1)) / per)} more round(s)`);
}
if (played.length >= 2) {
  const a = played[0], b = played.at(-1);
  check(b.fps >= FPS_DROP * a.fps, `last-round fps (${b.fps.toFixed(1)}) >= ${FPS_DROP} x first-round fps (${a.fps.toFixed(1)}) -- i.e. wall-clock frame time has not doubled`);
  check(b.clientMs <= CLIENT_GROWTH * a.clientMs, `last-round frame.client (${b.clientMs.toFixed(2)} ms) <= ${CLIENT_GROWTH} x first-round (${a.clientMs.toFixed(2)} ms)`);
}
if (rows.length >= 2) {
  const first = rows[0], last = rows.at(-1);
  console.log(`  trend over ${rows.length - 1} round(s): renderer RSS ${f1(last.rendererMB - first.rendererMB)} MB, GPU RSS ${f1(last.gpuMB - first.gpuMB)} MB, heap top ${f1((last.heapTopMB ?? NaN) - (first.heapTopMB ?? NaN))} MB, JS ${f1((last.jsMB ?? NaN) - (first.jsMB ?? NaN), 1)} MB`);
}
check(rows.length - 1 === ROUNDS, `completed ${Math.max(0, rows.length - 1)}/${ROUNDS} rounds`);

writeFileSync(join(OUT, 'trace.log'), gxtrace.join('\n') + '\n');
writeFileSync(join(OUT, 'rounds.json'), JSON.stringify(rows, null, 1));
console.log(`  [gxinput]/[gxwm]/[gxquit] trace: ${join(OUT, 'trace.log')}; per-round data: ${join(OUT, 'rounds.json')}`);
console.log(loadStamp('end'));
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: skirmish soak -- ${rows.length - 1}/${ROUNDS} rounds x ${MATCH_SECONDS} s, ${failures.length} failing check(s), ${((Date.now() - t0) / 60000).toFixed(1)} min; shots in ${OUT}`);
if (failures.length) { for (const f of failures) console.log('  - ' + f); exitCode = 1; }
await browser.close().catch(() => {});
srv.kill();
process.exit(exitCode);
