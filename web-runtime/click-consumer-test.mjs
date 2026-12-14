// SPDX-License-Identifier: GPL-3.0-or-later
// OPEN-ITEMS §0p, R7: when a left click reaches the engine but does nothing, the data must say WHO
// consumed it. This drives real CDP clicks into the Release engine (real GPU) and checks:
//
//   1. attribution (engine GxClickTrace.h, telemetry input.click / input.click_world):
//      a. shell: SOLO PLAY on the main menu  -> o=gui, s=1, a gadget, window ...MainMenu.wnd:ButtonSinglePlayer;
//      b. world: a click on open terrain in a skirmish -> o=world (the GUI passed it), and an
//         input.click_world record for the SAME press naming the translator that acted on it;
//      c. GUI:   ESC, then the Return button -> o=gui, a gadget, window ...QuitMenu.wnd:ButtonReturn;
//      and the page's ring (window.gxInputWatch.clicks()) holds the same outcomes in order, and the
//      hop counters the watchdog sums (input.sdl_left_down / wm_left_down / wm_left_down_used) are
//      really counted now (they were not before 2026-12-13: a template-literal escaping bug).
//      None of these legitimate GUI presses produces a dead-input verdict, toast or snapshot.
//   2. the dead-input snapshot (web/problem-report.js), via a stub window.gxDataset:
//      a. ONE "page but not SDL" verdict (clicks blocked from SDL for one window) -> no snapshot;
//      b. the condition held until the dead-input rule fires (3 verdicts within 60 s) -> exactly ONE
//         snapshot, well-formed (fields of docs/TELEMETRY.md "Dead-input snapshot"), carrying the
//         click outcomes, hop counters, focus, viewport/DPR, gauges, browser, and the +-5 s of
//         input/GUI telemetry; and scrubbed: a player name, room key, IP and path seeded into the
//         page and into a telemetry line appear nowhere in it;
//      c. after unblocking, clicks reach SDL again.
//   3. sabotage: the snapshot validator rejects broken copies (secret left in, field missing,
//      telemetry outside the window, wrong schema), and the attribution oracle rejects a world
//      click labelled as GUI and a GUI click labelled as world.
//
// Real GPU (google-chrome, ANGLE GL). Serves build/wasm-engine-release on PORT (default 8236).
// Usage (copy/paste): node web-runtime/click-consumer-test.mjs      (shots in $OUT, default /tmp/click-consumer-test)
import { spawn } from 'node:child_process';
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { parseWnd, toCanvas } from '../scripts/wnd-coords.mjs';
import { clickAt, waitFrames } from '../scripts/cdp-input.mjs';
import { loadStamp } from '../scripts/loadavg.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8236);
const BUILD = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
const BOOT_MS = Number(process.env.BOOT_MS || 240000);
const MATCH_MS = Number(process.env.MATCH_MS || 180000);
const OUT = process.env.OUT || '/tmp/click-consumer-test';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
console.log(loadStamp('start'));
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

// ---- oracles (pure; sabotaged below) ---------------------------------------------------------
// The click record for a press, by kind of consumer. `rec` is a page ring entry.
export function attributionProblem(rec, expect) {
  if (!rec) return 'no click record';
  if (expect.kind === 'world') {
    if (rec.outcome !== 'world') return `outcome ${rec.outcome}, expected world`;
    if (rec.window) return `a world press names a window (${rec.window})`;
    if (typeof rec.handler !== 'string') return 'no input.click_world record for this press';
    return null;
  }
  if (rec.outcome !== 'gui') return `outcome ${rec.outcome}, expected gui`;
  if (!rec.window || !rec.window.endsWith(expect.window)) return `window ${rec.window}, expected ...${expect.window}`;
  if (expect.gadget && !rec.gadget) return 'not marked as a gadget';
  if (expect.shell !== undefined && rec.shell !== expect.shell) return `shell=${rec.shell}, expected ${expect.shell}`;
  if (rec.handler !== undefined) return 'a GUI press has a world handler';
  return null;
}

const TEL_NAME = /^(input\.|gui\.|logic\.(paused|frame)$|engine\.active$|tel\.dropped$)/;
export function snapshotProblems(snap, forbidden) {
  const p = [];
  if (!snap || typeof snap !== 'object') return ['not an object'];
  if (snap.schema !== 'gx-input-snapshot/1') p.push(`schema ${snap.schema}`);
  if (typeof snap.verdict !== 'string' || !snap.verdict) p.push('no verdict');
  for (const k of ['page', 'sdl', 'wm', 'used']) if (!Number.isInteger(snap.hops?.[k])) p.push(`hops.${k} missing`);
  if (!Array.isArray(snap.clicks)) p.push('clicks not a list');
  for (const c of snap.clicks || []) if (!Number.isInteger(c.n) || typeof c.outcome !== 'string') p.push(`malformed click ${JSON.stringify(c)}`);
  if (typeof snap.focus?.hasFocus !== 'boolean' || typeof snap.focus?.visibility !== 'string' || !('active' in (snap.focus || {}))) p.push('focus incomplete');
  if (!Array.isArray(snap.viewport?.inner) || typeof snap.viewport?.dpr !== 'number' || !Array.isArray(snap.viewport?.canvas_backing)) p.push('viewport incomplete');
  if (!snap.gauges || typeof snap.gauges !== 'object') p.push('no gauges');
  if (!('build' in snap)) p.push('no build field');
  if (typeof snap.browser?.family !== 'string' || !Number.isInteger(snap.browser?.major)) p.push('browser not family + major');
  if (!Array.isArray(snap.telemetry) || !snap.telemetry.length) p.push('no telemetry lines');
  for (const t of snap.telemetry || []) {
    if (!TEL_NAME.test(t.n)) { p.push(`telemetry line outside the allowed set: ${t.n}`); break; }
    if (!(t.dt >= -5.5 && t.dt <= 5.5)) { p.push(`telemetry line at dt=${t.dt}, outside +-5 s`); break; }
  }
  const text = JSON.stringify(snap);
  if (text.length > 32000) p.push(`${text.length} bytes serialized, over the 32 KB budget (relay cap 64 KB)`);
  for (const f of forbidden) if (text.includes(f)) p.push(`contains excluded value "${f}"`);
  const allowed = new Set(['schema', 'verdict', 'detail', 'at_s', 'hops', 'clicks', 'focus', 'viewport', 'gauges', 'build', 'browser', 'telemetry']);
  for (const k of Object.keys(snap)) if (!allowed.has(k)) p.push(`unexpected field ${k}`);
  return p;
}

// ---- server + browser -------------------------------------------------------------------------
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
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();

// Seeded secrets (assembled at run time: ci.sh rejects a literal home path in a tracked script).
const SEED = { name: 'ZebraClickTester42', room: 'QWER-TY23', ip: '10.11.12.13', path: '/' + 'home' + '/someone/Games/Zero Hour/INIZH.big' };
const forbidden = [SEED.name, SEED.room, SEED.ip, '/' + 'home' + '/someone', 'INIZH.big'];
await page.addInitScript((seed) => {
  try { localStorage.setItem('gx-mp-name', seed.name); } catch {}
  window.__snaps = [];
  window.gxDataset = { snapshot(o) { window.__snaps.push(JSON.parse(JSON.stringify(o))); } };   // the upload agent's contract, stubbed
}, SEED);

const counters = new Map(); const lastGauge = new Map(); const clickLogs = []; const warns = []; const aborts = []; const frames = [];
page.on('console', (m) => { const t = m.text();
  if (t.startsWith('[gxotel] ')) {
    try { const r = JSON.parse(t.slice(9));
      if (r.k === 'counter') counters.set(r.n, (counters.get(r.n) || 0) + r.v);
      else if (r.k === 'log' && /^input\.click/.test(r.n)) clickLogs.push(r);
      else if (r.k === 'gauge' && r.n === 'logic.frame') frames.push(r.v);
      if (r.k === 'gauge') lastGauge.set(r.n, r.v);
    } catch {}
  } else if (t.startsWith('[gxinput]')) warns.push(t);
  if (/proxy_async|abort\(|Aborted|RuntimeError/i.test(t)) aborts.push(t); });
page.on('pageerror', (e) => aborts.push('pageerror: ' + e.message));
const c = (n) => counters.get(n) || 0;
const cdp = await ctx.newCDPSession(page);
const send = (method, params) => cdp.send(method, params);
async function pressKey(key, code, vk) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await waitFrames(send, undefined, 3, 300);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await waitFrames(send, undefined, 3, 300);
}
const geom = () => page.evaluate(() => { const cv = document.getElementById('canvas'); return { bw: cv.width, bh: cv.height, vh: innerHeight }; });
let box, g0, away;
async function refreshGeometry() { g0 = await geom(); box = await page.locator('#canvas').boundingBox(); away = [Math.round(box.x + box.width * 0.25), Math.round(box.y + box.height * 0.5)]; }
const toPage = (cv) => ({ x: Math.round(box.x + cv.x * box.width / g0.bw), y: Math.round(box.y + cv.y * box.height / g0.bh) });
const ring = () => page.evaluate(() => window.gxInputWatch ? window.gxInputWatch.clicks() : null);
// Click and return the page-ring record of THAT press (the newest one after the click), waiting for
// the 1 Hz telemetry flush and, for world presses, the click_world record.
async function clickAndRecord(x, y, label, wantWorld) {
  const before = (await ring()).map((r) => r.n);
  const lastN = before.length ? Math.max(...before) : 0;
  const sdlBefore = c('input.sdl_left_down');
  await clickAt(send, undefined, x, y, { approachFrom: away });
  let rec = null;
  for (let i = 0; i < 20 && !(rec && (!wantWorld || rec.handler !== undefined)); i++) {
    await sleep(300);
    const r = await ring();
    rec = r.filter((e) => e.n > lastN).pop() || null;
  }
  console.log(`  ${label}: ${JSON.stringify(rec)}`);
  if (!rec && c('input.sdl_left_down') === sdlBefore) {
    // The press never became an SDL event: the §0p "clicks reach the page but not SDL" state, live.
    // input.sdl_buttons (SDL's own mask, 1 Hz) and the ring-full counters say which cause it was.
    console.log(`  NOTE: this press reached the page but not SDL (§0p). input.sdl_buttons=${lastGauge.get('input.sdl_buttons')}` +
      ` sdl_left_down_dropped=${c('input.sdl_left_down_dropped')} sdl_ring_full_dropped=${c('input.sdl_ring_full_dropped')}` +
      ` gui.quit_menu_visible=${lastGauge.get('gui.quit_menu_visible')} logic.paused=${lastGauge.get('logic.paused')}`);
  }
  return rec;
}

console.log(`booting the shell on :${PORT} (${BUILD})`);
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 60000 });
{
  const dl = Date.now() + BOOT_MS; let gg = null;
  while (Date.now() < dl) { gg = await geom().catch(() => null); if (gg && gg.bh === gg.vh && gg.bw >= 1000) break; gg = null; await sleep(500); }
  check(!!gg, 'booted: canvas sized for the viewport');
  if (!gg) { await browser.close(); process.exit(1); }
  await sleep(12000);
}
await refreshGeometry();
for (let i = 0; i < 10; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + 8 + i * 20), y: Math.round(box.y + box.height - 60) }); await sleep(40); }
await sleep(1500);

// ---- 1a. shell: SOLO PLAY ----
console.log('\n1. attribution');
const hopsBefore = await page.evaluate(() => window.gxInputWatch.hops());
const solo = toPage(centre(mainMenu, 'ButtonSinglePlayer', g0.bw, g0.bh));
const recSolo = await clickAndRecord(solo.x, solo.y, 'SOLO PLAY', false);
check(!attributionProblem(recSolo, { kind: 'gui', window: 'MainMenu.wnd:ButtonSinglePlayer', gadget: true, shell: true }),
  'shell: SOLO PLAY is attributed to the gadget MainMenu.wnd:ButtonSinglePlayer, in the shell', attributionProblem(recSolo, { kind: 'gui', window: 'MainMenu.wnd:ButtonSinglePlayer', gadget: true, shell: true }));
await sleep(1500);
const hopsAfter = await page.evaluate(() => window.gxInputWatch.hops());
check(hopsAfter.sdl > hopsBefore.sdl && hopsAfter.wm > hopsBefore.wm && hopsAfter.used > hopsBefore.used,
  `the page watchdog now really counts the hop counters (sdl ${hopsBefore.sdl}->${hopsAfter.sdl}, wm ${hopsBefore.wm}->${hopsAfter.wm}, used ${hopsBefore.used}->${hopsAfter.used})`);
check(hopsAfter.sdl === c('input.sdl_left_down') && hopsAfter.wm === c('input.wm_left_down'), 'the watchdog sums agree with the console telemetry',
  `${JSON.stringify(hopsAfter)} vs sdl=${c('input.sdl_left_down')} wm=${c('input.wm_left_down')}`);
await sleep(2000);
const skirmish = toPage(centre(mainMenu, 'ButtonSkirmish', g0.bw, g0.bh));
await clickAt(send, undefined, skirmish.x, skirmish.y, { approachFrom: away });
await sleep(3000);
const fBefore = frames.length;
const start = toPage(centre(skirmishMenu, 'ButtonStart', g0.bw, g0.bh));
await clickAt(send, undefined, start.x, start.y, { approachFrom: away });
console.log('  START clicked; waiting for the match...');
let started = false;
{ const dl = Date.now() + MATCH_MS; while (Date.now() < dl) { const s = frames.slice(fBefore); const back = s.findIndex((v, i) => i > 0 && v < s[i - 1]); if (back >= 0 && s.length - back > 60) { started = true; break; } await sleep(2000); } }
check(started, 'a skirmish started through the menu');
if (!started) { await page.screenshot({ path: join(OUT, 'no-match.png') }); await browser.close(); process.exit(1); }
await sleep(6000);
await refreshGeometry();

// ---- 1b. world ----
const tx = Math.round(box.x + box.width * 0.62), ty = Math.round(box.y + box.height * 0.42);
const recWorld = await clickAndRecord(tx, ty, 'terrain', true);
check(!attributionProblem(recWorld, { kind: 'world' }), `world: a terrain click passed the GUI and reached the world (handler ${recWorld && recWorld.handler}, ${recWorld && recWorld.commands} command(s))`, attributionProblem(recWorld, { kind: 'world' }));
check(clickLogs.some((l) => l.n === 'input.click_world' && new RegExp(`^n=${recWorld && recWorld.n} `).test(l.d)), 'the engine emitted input.click_world for that same press');

// ---- 1c. GUI: ESC menu, Return ----
await pressKey('Escape', 'Escape', 27);
await sleep(2500);
await page.screenshot({ path: join(OUT, 'quitmenu.png') });
const ret = toPage(centre(quitMenu, 'ButtonReturn', g0.bw, g0.bh));
const recRet = await clickAndRecord(ret.x, ret.y, 'ESC menu Return', false);
check(!attributionProblem(recRet, { kind: 'gui', window: 'QuitMenu.wnd:ButtonReturn', gadget: true, shell: false }),
  'GUI: the Return click is attributed to the gadget QuitMenu.wnd:ButtonReturn, not the world', attributionProblem(recRet, { kind: 'gui', window: 'QuitMenu.wnd:ButtonReturn', gadget: true, shell: false }));
await sleep(5000);   // two watchdog windows after the Return click
const r1 = await ring();
check(r1.length >= 3 && r1.map((e) => e.n).every((n, i, a) => !i || n > a[i - 1]), `the page ring holds the presses in order (${r1.length} entries)`);
const st1 = await page.evaluate(() => ({ s: window.gxProblem._state(), snaps: window.__snaps.length }));
check(!warns.some((w) => /GUI swallowed|dead state/.test(w)), 'legitimate GUI presses (menu buttons, Return) raised no dead-input verdict', warns.filter((w) => /GUI swallowed|dead state/.test(w)).join(' | '));
check(!st1.s.toastShown.input && st1.snaps === 0, 'no input toast and no snapshot so far', JSON.stringify(st1));

// ---- 1d. normal play on the HUD: radar presses are the HUD working, not a swallow ----
// 2026-12-13 field report: a "Something went wrong" toast during normal play. Presses on the
// in-game HUD's own windows (the radar, ControlBar.wnd:LeftHUD) and selection clicks made the old
// counter rule ("used" === "wm") say "the GUI swallowed every click". Several radar presses inside
// one 2 s watchdog window must raise no verdict, no toast and no snapshot.
{
  const rx = Math.round(box.x + box.width * 0.09), ry = Math.round(box.y + box.height * 0.87);
  const recRadar = await clickAndRecord(rx, ry, 'radar (HUD)', false);
  check(!!recRadar && /^ControlBar\.wnd/.test(String(recRadar.window || '')) && recRadar.outcome === 'gui',
    'the radar press is attributed to an in-game HUD window (ControlBar.wnd...), so this section tests the HUD case', JSON.stringify(recRadar));
  for (let i = 0; i < 3; i++) { await clickAt(send, undefined, rx + 6 * i, ry - 4 * i, { approachFrom: [rx + 40, ry - 40] }); await sleep(150); }
  await sleep(1000);
  for (let i = 0; i < 2; i++) { await clickAt(send, undefined, rx - 6 * i, ry + 3 * i, { approachFrom: [rx + 40, ry - 40] }); await sleep(150); }
  await sleep(5000);
  const hudWarn = warns.filter((w) => /GUI swallowed/.test(w));
  const st = await page.evaluate(() => ({ s: window.gxProblem._state(), snaps: window.__snaps.length }));
  check(!hudWarn.length, 'repeated HUD (radar) presses raised no "GUI swallowed" verdict', hudWarn.join(' | '));
  check(!st.s.toastShown.input && st.snaps === 0, 'no input toast and no snapshot after normal HUD play', JSON.stringify(st));
}

// ---- 2. forced dead input: presses reach the page but not SDL ----
console.log('\n2. dead-input snapshot');
await page.evaluate((s) => {
  const k = document.getElementById('mpkey'); if (k) k.value = s.room;   // typed into the join box
  window.__gxBlock = (e) => { e.stopImmediatePropagation(); e.preventDefault(); };
  // A telemetry line carrying secrets, the way an engine log detail could: the snapshot takes gui.*
  // lines, so one injected near the verdict is inside the window and must come out scrubbed.
  window.__gxSecretLine = () => window.gxTelemetry('{"seq":0,"k":"log","n":"gui.test_secret","d":"' + s.name + ' ' + s.room + ' ' + s.ip + ' ' + s.path + '"}');
}, SEED);
const injectSecret = () => page.evaluate(() => window.__gxSecretLine());
// SDL3's Emscripten backend binds POINTER events on the canvas (web/touch-controls.js). A capture
// listener on the canvas added now runs after the page's own press counter (same phase, registered
// earlier) and before SDL's listener, so the page counts the press and SDL never sees it.
const block = () => page.evaluate(() => { const cv = document.getElementById('canvas'); for (const t of ['pointerdown', 'pointerup', 'mousedown', 'mouseup']) cv.addEventListener(t, window.__gxBlock, true); });
const unblock = () => page.evaluate(() => { const cv = document.getElementById('canvas'); for (const t of ['pointerdown', 'pointerup', 'mousedown', 'mouseup']) cv.removeEventListener(t, window.__gxBlock, true); });
const pns = () => warns.filter((w) => /clicks reach the page but not SDL/.test(w)).length;
const sdl0 = c('input.sdl_left_down');
await block();
const pair = async (dx) => { await clickAt(send, undefined, tx + dx, ty, { approachFrom: away }); await clickAt(send, undefined, tx + dx + 15, ty, { approachFrom: away }); };
// Two pairs back to back: the watchdog wants >= 2 presses in one 2 s window, and one pair can
// straddle a window edge. Verdicts of a kind are >= 8 s apart, so this is still ONE verdict.
await pair(0); await pair(8);
for (let i = 0; i < 24 && pns() < 1; i++) await sleep(500);
check(pns() === 1, `one "page but not SDL" verdict from one short burst of blocked presses (${pns()})`);
await sleep(6500);
check(await page.evaluate(() => window.__snaps.length) === 0, 'a single "page but not SDL" verdict produced NO snapshot (the noisy single verdict)');
// Hold the condition: a blocked pair every ~3 s until the 3rd verdict (verdicts are 8 s apart).
for (let i = 0; i < 12 && pns() < 3; i++) { await pair(20 + i * 4); await injectSecret(); await sleep(2600); }
await injectSecret();
check(pns() >= 3, `the held condition produced ${pns()} verdicts`);
await unblock();
await sleep(7000);   // the snapshot waits 5 s for the telemetry after the verdict
check(c('input.sdl_left_down') === sdl0, `while blocked, no press reached SDL (sdl +${c('input.sdl_left_down') - sdl0})`);
const snaps = await page.evaluate(() => window.__snaps);
check(snaps.length === 1, `exactly one snapshot handed to window.gxDataset.snapshot (${snaps.length})`);
const snap = snaps[0];
writeFileSync(join(OUT, 'snapshot.json'), JSON.stringify(snap, null, 2) + '\n');
if (snap) console.log(`  snapshot: ${JSON.stringify(snap).length} bytes, ${snap.telemetry.length} telemetry lines, ${snap.clicks.length} clicks`);
const probs = snapshotProblems(snap, forbidden);
check(!probs.length, 'the snapshot is well-formed and scrubbed', probs.join('; '));
if (snap) {
  check(/clicks reach the page but not SDL/.test(snap.verdict), `its verdict is the dead-input one (${snap.verdict})`);
  check(snap.hops.page - snap.hops.sdl >= 6, `its hop counters show the lost presses (page ${snap.hops.page}, sdl ${snap.hops.sdl})`);
  check(snap.clicks.some((e) => e.window && /QuitMenu\.wnd:ButtonReturn$/.test(e.window)) || snap.clicks.some((e) => e.outcome === 'world'), 'it carries the recent click outcomes');
  check(snap.telemetry.some((t) => t.n === 'gui.test_secret') && JSON.stringify(snap.telemetry).includes('[redacted]'), 'the seeded telemetry line is inside the window and came out redacted');
  check(snap.telemetry.some((t) => /^gui\./.test(t.n) && t.k === 'gauge'), 'the +-5 s telemetry includes gui.* gauges');
  const dts = snap.telemetry.map((t) => t.dt), frameLines = snap.telemetry.filter((t) => t.n === 'logic.frame').length;
  check(Math.min(...dts) <= -2 && Math.max(...dts) >= 2, `its telemetry spans both sides of the verdict (dt ${Math.min(...dts)}..${Math.max(...dts)} s)`);
  check(frameLines > 0 && frameLines <= 12, `logic.frame is thinned to one per telemetry chunk (${frameLines} lines)`);
  check(snap.telemetry.some((t) => t.n === 'input.sdl_buttons' && t.k === 'gauge' && t.v === 0),
    "it carries SDL's own button mask (input.sdl_buttons, 0: SDL holds no button, so the presses were blocked before SDL, not ignored by it)");
  check(snap.viewport.dpr === 1 && snap.viewport.inner[0] === 1280, `viewport and DPR recorded (${JSON.stringify(snap.viewport)})`);
}
check(await page.evaluate(() => window.gxProblem.build().full.includes('Last left presses, who took each')), 'the problem report lists the click outcomes');
const reportClicks = await page.evaluate(() => window.gxProblem.build().full.split('\n').filter((l) => /#\d+ (gui|world)/.test(l)));
check(reportClicks.some((l) => /ButtonReturn/.test(l)) || reportClicks.some((l) => / world /.test(l)), `the report names who took recent presses (${reportClicks.length} lines)`, reportClicks.join(' | '));
// 2c. unblocked again
const sdl1 = c('input.sdl_left_down');
await clickAt(send, undefined, tx, ty + 20, { approachFrom: away });
await sleep(2500);
check(c('input.sdl_left_down') > sdl1, 'after unblocking, a click reaches SDL again');

// ---- 3. sabotage ----
console.log('\n3. sabotage');
const mustReject = (label, problems) => check(problems.length > 0, `sabotage "${label}" rejected (${(problems[0] || 'ACCEPTED').slice(0, 90)})`);
if (snap) {
  const cp = () => JSON.parse(JSON.stringify(snap));
  { const s = cp(); s.telemetry[0].d = SEED.name + ' joined'; mustReject('secret left in a telemetry line', snapshotProblems(s, forbidden)); }
  { const s = cp(); s.detail = { note: 'from ' + SEED.ip }; mustReject('IP left in the detail', snapshotProblems(s, forbidden)); }
  { const s = cp(); delete s.hops; mustReject('hop counters missing', snapshotProblems(s, forbidden)); }
  { const s = cp(); s.telemetry.push({ seq: 1, k: 'gauge', n: 'gui.modal', v: 0, dt: 9.5 }); mustReject('telemetry outside +-5 s', snapshotProblems(s, forbidden)); }
  { const s = cp(); s.telemetry.push({ seq: 1, k: 'span', n: 'frame.logic', ms: 3, dt: 0 }); mustReject('telemetry outside the allowed names', snapshotProblems(s, forbidden)); }
  { const s = cp(); s.schema = 'gx-input-snapshot/0'; mustReject('wrong schema', snapshotProblems(s, forbidden)); }
  { const s = cp(); s.typed = 'hello'; mustReject('an extra field', snapshotProblems(s, forbidden)); }
  { const s = cp(); s.telemetry = Array.from({ length: 1000 }, (_, i) => ({ seq: i, k: 'log', n: 'input.click', d: 'n=' + i + ' o=gui s=0 r=hit g=1 w=ControlBar.wnd:ButtonCommand01', dt: 0 })); mustReject('oversized snapshot', snapshotProblems(s, forbidden)); }
}
mustReject('world press labelled gui', [attributionProblem(recWorld && { ...recWorld, outcome: 'gui', window: 'X.wnd:Y' }, { kind: 'world' })].filter(Boolean));
mustReject('GUI press labelled world', [attributionProblem(recRet && { ...recRet, outcome: 'world', window: null }, { kind: 'gui', window: 'QuitMenu.wnd:ButtonReturn', gadget: true })].filter(Boolean));
mustReject('GUI press with the wrong window', [attributionProblem(recRet && { ...recRet, window: 'ControlBar.wnd:ButtonCommand01' }, { kind: 'gui', window: 'QuitMenu.wnd:ButtonReturn', gadget: true })].filter(Boolean));

check(aborts.length === 0, 'no engine aborts / page errors', aborts.slice(0, 2).join(' | '));
writeFileSync(join(OUT, 'gxinput.log'), warns.join('\n') + '\n');
console.log(loadStamp('end'));
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: click-consumer attribution + dead-input snapshot — ${failures.length} failing check(s); snapshot and shots in ${OUT}`);
await browser.close();
srv.kill();
process.exit(failures.length ? 1 : 0);
