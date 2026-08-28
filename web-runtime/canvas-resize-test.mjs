// SPDX-License-Identifier: GPL-3.0-only
// The canvas backing store must survive a browser-window resize — the "fullscreen breaks the
// game" defect (user report on generals.fadilabib.com, 2026-08-27: enter fullscreen via ⛶ and
// the layout shifts, the frame looks stale, the cursor lands far from the pointer).
//
// Mechanism under test. On wasm the engine fixes its internal resolution at boot (SDL3Main.cpp
// injects -xres/-yres = the viewport) and `handleWindowEvent` ignores SDL_EVENT_WINDOW_RESIZED.
// SDL3's Emscripten backend, however, treats a RESIZABLE window as "the canvas follows the
// page": on every window `resize` event Emscripten_HandleResize reads the canvas CSS size (the
// aspect-fit that web/game-html.mjs's fit() just applied) and REWRITES canvas.width/height to it,
// then reports RESIZED so window->w becomes the CSS width. The engine keeps rendering at the
// boot resolution into a canvas of another size (stale frame in a corner), and the pointer
// scale window->w / css_w collapses to 1:1 CSS pixels while the engine still divides by its
// boot resolution — an offset that grows with distance from the origin. Entering fullscreen is
// simply the largest resize a player ever performs, so it is where the defect was noticed.
//
// Oracle: canvas.width/height before vs after a NON-uniform viewport change. Wrong state cannot
// pass: with SDL_WINDOW_RESIZABLE on the wasm window the backing follows the new CSS size (it
// did — see the first red run recorded in docs/OPEN-ITEMS.md §0k); with it off, SDL never
// touches the canvas on a page resize and only the engine's own SDL_SetWindowSize can. Two
// preconditions are asserted so a pass cannot come from a resize that never happened: the
// viewport really changed, and fit() really re-laid the CSS box.
//
// Boot oracle: canvas.width === innerWidth. Only SDL_SetWindowSize(viewport) in SDL3Main.cpp
// produces that (a fresh canvas is 300x150), and it runs right after Emscripten_CreateWindow
// registered the very resize handler this test provokes — so it proves the handler is live.
//
// Self-serves the Release tree (what generals.fadilabib.com runs) on :8193 with the packed
// assets falling back to build/wasm-engine (serve-game.mjs does that). GX_BUILD_DIR overrides.
// Usage: node web-runtime/canvas-resize-test.mjs
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8193);
const BOOT_DEADLINE_MS = Number(process.env.BOOT_MS || 180000);
const OUT = process.env.OUT || '/tmp/canvas-resize';
mkdirSync(OUT, { recursive: true });

const failures = [];
const check = (ok, msg, extra) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`);
  if (!ok) failures.push(msg);
};

// Serve the tree ourselves and poll OUR child for liveness before trusting the port — a stale
// listener from a previous run answers readiness instantly (the squatter trap, HARNESS-TRAPS §4).
const srv = spawn('node', [join(repo, 'scripts', 'serve-game.mjs')], {
  env: { ...process.env, PORT: String(PORT),
    GX_BUILD_DIR: process.env.GX_BUILD_DIR || 'build/wasm-engine-release' },
  cwd: repo, stdio: ['ignore', 'pipe', 'pipe'],
});
let srvDied = '';
srv.on('exit', (c) => { srvDied = `serve-game.mjs exited early (code ${c})`; });
const ready = await (async () => {
  for (let i = 0; i < 100; i++) {
    if (srvDied) return false;
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/`, { method: 'HEAD' });
      if (r.ok || r.status === 404) return true;
    } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
})();
if (!ready) { console.error(`FAIL: server never came up on :${PORT} ${srvDied}`); srv.kill(); process.exit(1); }

const browser = await chromium.launch({ headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
// Deliberately NOT 4:3 and not the size we will resize to, so the aspect-fit has work to do.
const V0 = { width: 1280, height: 800 };
const ctx = await browser.newContext({ viewport: V0, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const logs = [];
page.on('console', m => logs.push(m.text()));
page.on('pageerror', e => logs.push('[pageerror] ' + e.message));

const geom = () => page.evaluate(() => {
  const cv = document.getElementById('canvas');
  const r = cv.getBoundingClientRect();
  return { bw: cv.width, bh: cv.height, cw: Math.round(r.width), ch: Math.round(r.height),
    vw: window.innerWidth, vh: window.innerHeight, fs: !!document.fullscreenElement };
});

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 60000 });
console.log('booting until SDL sizes the canvas to the viewport...');
const deadline = Date.now() + BOOT_DEADLINE_MS;
let g0 = null;
while (Date.now() < deadline) {
  const g = await geom().catch(() => null);
  if (g && g.bw === g.vw && g.bh === g.vh) { g0 = g; break; }
  await page.waitForTimeout(500);
}
check(!!g0, `the engine created its SDL window and sized the canvas to the ${V0.width}x${V0.height} viewport`,
  `last geometry ${JSON.stringify(await geom().catch(() => null))}; tail: ${logs.slice(-5).join(' | ')}`);
if (!g0) { await browser.close(); srv.kill(); process.exit(1); }
console.log(`  boot geometry: ${JSON.stringify(g0)}`);
// Let the engine get past init so a resize lands on a running game, not a half-built one.
await page.waitForTimeout(5000);
await page.screenshot({ path: join(OUT, '1-before.png') });

// --- the resize: non-uniform, so the aspect-fit CSS box differs from the backing in BOTH axes ---
const V1 = { width: 1600, height: 1200 };
await page.setViewportSize(V1);
await page.waitForTimeout(1500);                       // fit() polls at 250 ms; SDL's handler is sync
const g1 = await geom();
await page.screenshot({ path: join(OUT, '2-after-resize.png') });
console.log(`  after resize: ${JSON.stringify(g1)}`);

check(g1.vw === V1.width && g1.vh === V1.height, 'precondition: the viewport actually changed');
check(g1.cw !== g0.cw || g1.ch !== g0.ch, 'precondition: fit() re-laid the canvas CSS box for the new viewport',
  `css ${g0.cw}x${g0.ch} -> ${g1.cw}x${g1.ch}`);
check(g1.bw === g0.bw && g1.bh === g0.bh,
  'the canvas BACKING store is untouched by a page resize (the engine still owns its resolution)',
  `backing ${g0.bw}x${g0.bh} -> ${g1.bw}x${g1.bh}. If it followed the CSS box, SDL_WINDOW_RESIZABLE is ` +
  `back on the wasm window (SDL3Main.cpp): Emscripten_HandleResize rewrites the canvas on every resize.`);
const aspectOk = Math.abs(g1.cw / g1.ch - g0.bw / g0.bh) < 0.01;
check(aspectOk, 'the CSS box keeps the backing aspect (fit() contract: pointer scale stays exact)',
  `css aspect ${(g1.cw / g1.ch).toFixed(3)} vs backing ${(g0.bw / g0.bh).toFixed(3)}`);

// --- shrink, the other direction. NOT back to V0: a broken build re-fits the backing to the CSS
// box, and the CSS box for the boot viewport IS the boot backing, so "back to V0" would pass by
// coincidence. A third size whose aspect-fit differs from the boot backing cannot.
const V2 = { width: 1000, height: 900 };
await page.setViewportSize(V2);
await page.waitForTimeout(1500);
const g2 = await geom();
check(g2.bw === g0.bw && g2.bh === g0.bh, 'shrinking leaves the backing alone too',
  `backing ${g2.bw}x${g2.bh}`);

// --- fullscreen itself, best effort. Headless Chromium sets document.fullscreenElement on the ⛶
// click but has no real screen to grow into, so innerWidth does not change and no `resize` fires
// -- a pass here would be vacuous. Assert only if the viewport actually changed; otherwise say so
// rather than pass silently. The resize assertions above exercise the same SDL handler; the live
// ⛶ check with eyes on the cursor is MANUAL-TESTS.md T8.
await page.click('#gxfs').catch(() => {});
await page.waitForTimeout(1500);
const g3 = await geom();
if (g3.fs && (g3.vw !== g2.vw || g3.vh !== g2.vh)) {
  await page.screenshot({ path: join(OUT, '3-fullscreen.png') });
  console.log(`  fullscreen geometry: ${JSON.stringify(g3)}`);
  check(g3.bw === g0.bw && g3.bh === g0.bh, 'entering fullscreen via ⛶ leaves the backing alone',
    `backing ${g3.bw}x${g3.bh}`);
} else {
  console.log(`  note: ⛶ ${g3.fs ? 'entered fullscreen but the viewport did not change' : 'did not enter fullscreen'}` +
    ' under headless Chromium, so no resize fired and nothing is asserted for it here (see header).');
}
await page.evaluate(() => document.exitFullscreen()).catch(() => {});

// --- fullscreen RESOLUTION LOCKING: web/game-keys.js reacts to fullscreenchange AND resize by
// calling Module._gx_apply_render_resolution(innerWidth, innerHeight) so the engine's internal
// render resolution follows the real screen (native where the 4:3..16:9 band allows it, narrowed
// like every other listed resolution otherwise -- W3DDisplay.cpp's buildFilteredResolutions).
//
// This is completing yesterday's SDL_WINDOW_RESIZABLE fix, not just adding a feature: SDL3's own
// Emscripten backend (SDL_emscriptenevents.c:533) auto-fills the canvas to the viewport on ANY
// resize whenever `window->flags & SDL_WINDOW_FULLSCREEN` is set, REGARDLESS of the RESIZABLE
// flag -- "fullscreen windows can resize on Emscripten, and the canvas should fill it" per its own
// comment. That flag flips via SDL's OWN fullscreenchange listener (registered separately, INSIDE
// the wasm module), so a genuine fullscreen transition still auto-fills the canvas UNCLAMPED, with
// the engine's internal resolution/camera never told -- reproducing the exact original "stale
// frame in a corner, cursor off" defect. Confirmed by direct repro+screenshot before this fix.
// Real OS fullscreen doesn't grow headless Chromium's viewport (see the best-effort block above)
// -- that's the browser gesture, which is unautomatable, not the mechanism this section tests. So
// the viewport is driven directly via setViewportSize (that DOES work headless), and the SAME
// event order a real transition produces is reproduced deliberately: fullscreenchange dispatches
// FIRST (this is what flips SDL's internal flag, via its own listener, same as a real browser),
// THEN the viewport actually changes -- only with the flag already set does SDL's reactive,
// UNCLAMPED auto-fill actually fire, which is what a fix needs to survive, not just avoid.
//
// A FRESH page, not the one above: the earlier best-effort block did a real #gxfs click (which
// can genuinely win user-activation headless) followed by exitFullscreen() -- confirmed by an
// isolated repro to leave an async real fullscreen transition still in flight, which raced a
// reused page's state and produced a false pass. A clean boot has no such history.
const page2 = await ctx.newPage();
const logs2 = [];
page2.on('console', m => logs2.push(m.text()));
await page2.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 60000 });
const geom2 = () => page2.evaluate(() => {
  const cv = document.getElementById('canvas');
  return { bw: cv.width, bh: cv.height, vw: window.innerWidth, vh: window.innerHeight,
    fs: !!document.fullscreenElement };
});
console.log('page2: booting for the resolution-locking checks...');
{
  const deadline2 = Date.now() + BOOT_DEADLINE_MS;
  let g = null;
  while (Date.now() < deadline2) {
    g = await geom2().catch(() => null);
    if (g && g.bw === g.vw && g.bh === g.vh) break;
    g = null;
    await page2.waitForTimeout(500);
  }
  check(!!g, 'page2: booted and sized to its own viewport before the resolution-locking checks run');
}
await page2.waitForTimeout(2000);

async function waitForBacking(expectedW, expectedH, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 10000);
  let g = await geom2();
  while (Date.now() < deadline && !(g.bw === expectedW && g.bh === expectedH)) {
    await page2.waitForTimeout(250);
    g = await geom2();
  }
  return g;
}
async function simulateFullscreenTo(vw, vh, expectedW, expectedH) {
  // Order matters: fullscreenchange FIRST (flips SDL's internal SDL_WINDOW_FULLSCREEN flag via
  // its own listener) so the SUBSEQUENT resize is the one SDL's Emscripten_HandleResize treats as
  // a fullscreen resize -- reactively (and unclamped) filling the canvas to the new viewport
  // before this fix's own (deferred) correction has a chance to run and re-clamp it.
  await page2.evaluate(() => {
    Object.defineProperty(document, 'fullscreenElement', { value: document.getElementById('canvas'), configurable: true });
    document.dispatchEvent(new Event('fullscreenchange'));
  });
  await page2.setViewportSize({ width: vw, height: vh });
  return waitForBacking(expectedW, expectedH);
}
async function simulateExitFullscreen(vw, vh, expectedW, expectedH) {
  // Reverse order from entering: a real browser has ALREADY resized the window by the time
  // fullscreenchange fires on exit, so innerWidth/innerHeight are current when the handler reads
  // them. Resizing first, then dispatching, reproduces that -- exiting also turns SDL's internal
  // fullscreen flag off, so there's no reactive-fill race left to survive on this side anyway.
  await page2.setViewportSize({ width: vw, height: vh });
  await page2.evaluate(() => {
    Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true });
    document.dispatchEvent(new Event('fullscreenchange'));
  });
  return waitForBacking(expectedW, expectedH);
}

// Ultrawide: 2560x1080 (~2.37:1) exceeds the engine's 16:9 ceiling. buildFilteredResolutions'
// exact clamp is maxW = h*16/9 -- for h=1080 that's 1920, not the full 2560.
const gUltrawide = await simulateFullscreenTo(2560, 1080, 1920, 1080);
console.log(`  ultrawide fullscreen geometry: ${JSON.stringify(gUltrawide)}`);
check(gUltrawide.bh === 1080, 'ultrawide fullscreen: backing height matches the real screen',
  `bh=${gUltrawide.bh}`);
check(gUltrawide.bw === 1920,
  'ultrawide fullscreen: backing width is clamped to the 16:9 ceiling (1080*16/9=1920), not stretched to 2560',
  `bw=${gUltrawide.bw}`);

// 16:10 (1920x1200, 1.6:1) sits inside the engine's 4:3..16:9 band already (1.333 <= 1.6 <=
// 1.778) -- no clamp needed, backing should match the real screen exactly.
const g16by10 = await simulateFullscreenTo(1920, 1200, 1920, 1200);
console.log(`  16:10 fullscreen geometry: ${JSON.stringify(g16by10)}`);
check(g16by10.bw === 1920 && g16by10.bh === 1200,
  '16:10 fullscreen: backing matches the real screen exactly (already inside the 4:3..16:9 band)',
  `backing ${g16by10.bw}x${g16by10.bh}`);

// Exiting fullscreen restores the resolution to match wherever the window actually is now --
// NOT the original boot size, which would pass by coincidence if the feature just reset state
// rather than actually reading the current viewport.
const gRestored = await simulateExitFullscreen(1280, 832, 1280, 832);
console.log(`  restored-windowed geometry: ${JSON.stringify(gRestored)}`);
check(gRestored.bw === 1280 && gRestored.bh === 832,
  'exiting fullscreen restores the backing to the current (not the original boot) windowed size',
  `backing ${gRestored.bw}x${gRestored.bh}`);

// A PLAIN resize (no fullscreenchange at all) must still leave the backing alone -- yesterday's
// fix, unaffected by today's feature: only an actual fullscreenchange event drives a resolution
// change.
await page2.setViewportSize({ width: 1400, height: 1000 });
await page2.waitForTimeout(1500);
const gPlain = await geom2();
check(gPlain.bw === gRestored.bw && gPlain.bh === gRestored.bh,
  'a plain resize with no fullscreenchange still leaves the backing untouched',
  `backing ${gPlain.bw}x${gPlain.bh}, expected unchanged from ${gRestored.bw}x${gRestored.bh}`);
await page2.close();

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: canvas backing survives page resize — ` +
  `${failures.length} failing check(s); shots in ${OUT}`);
await browser.close();
srv.kill();
process.exit(failures.length ? 1 : 0);
