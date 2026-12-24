// SPDX-License-Identifier: GPL-3.0-or-later
// The render resolution follows the browser viewport -- windowed AND fullscreen -- without
// resetting the game. Replaces canvas-resize-test.mjs, whose contract ("a plain resize leaves the
// backing alone, fullscreen is CSS scaling") is the behaviour the user rejected on 2026-08-28:
// "resizing the chrome window doesn't adjust the resolution".
//
// What broke before this gate existed (docs/archive/RESULTS-2026-08-28-fullscreen-native-resolution-findings.md):
// the bridge reused the Options menu's resolution sequence -- setDisplayMode followed by
// TheShell->recreateWindowLayouts() -- which is only valid at the top-level main menu. Fired
// mid-match it destroys and re-pushes every (hidden) shell screen, re-running MainMenuInit ->
// showShellMap(TRUE) -> TheGameLogic->exitGame() on a real skirmish, and recreateControlBar()
// without the match-start scheme setup leaves the HUD scattered over the terrain (reproduced
// 2026-08-28 with the repro this file grew out of). Fired from an undebounced resize listener it
// runs once per resize event, i.e. dozens of times during a window drag.
//
// Oracles, none of which can pass vacuously:
//   * canvas.width/height after each viewport change -- the mechanism ran and clamped correctly
//     (4:3..16:9 band, >= the engine floor in GameDefines.h). Wrong band arithmetic or a dead listener fails here.
//   * engine stderr "Shell::doPush() called with layoutFile='Menus/MainMenu.wnd'" (Shell.cpp's
//     unconditional DEBUG fprintf, present in Release; the page's printErr filter drops it, so
//     Module.printErr is wrapped) -- counts shell rebuilds. Exactly ONE per settled gesture at the
//     menu (debounce), exactly ZERO mid-match (the exitGame path is never entered).
//   * the logic.frame gauge series stays monotonic -- a backwards step means a new game world
//     replaced the running one (the harnesses' established "match START" signature).
//   * the main menu is actually VISIBLE after every rebuild: the interior of MainMenu.wnd's
//     ButtonSinglePlayer (a flat, near-black fill) is sampled from a screenshot at its .wnd position
//     scaled to the canvas (scripts/wnd-coords.mjs). Calibrated against the boot screenshot first,
//     so a wrong transform reports "inconclusive" rather than passing. This is the check the
//     2026-08-28 pass-3 review lacked: geometry was right while the UI was wrong, and on the first
//     green run of THIS file the menu had silently vanished after a mouse-move + resize (a
//     transition group mid-flight held pointers to the windows the rebuild destroyed) while every
//     geometry and counter check passed.
//   * zero aborts / page errors.
// Note the -file boot used for the match half sets m_initialFile, which makes showShellMap()
// return early -- so the exitGame consequence itself cannot be observed here, only its cause
// (the MainMenu re-push). That is why the doPush count is the oracle, not the rewind.
//
// Serves build/wasm-engine-release (what generals.fadilabib.com runs) on two ports: the menu on
// PORT, a skirmish (MAP -> -file) on PORT+1. GX_BUILD_DIR overrides. Real GPU via
// /usr/bin/google-chrome when present (a skirmish on SwiftShader is too slow to be a fair test).
// Usage: node web-runtime/resize-resolution-test.mjs        (shots in $OUT, default /tmp/resize-resolution)
import { spawn } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { parseWnd, toCanvas } from '../scripts/wnd-coords.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8193);
const BUILD = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
const BOOT_MS = Number(process.env.BOOT_MS || 240000);
const OUT = process.env.OUT || '/tmp/resize-resolution';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
const check = (ok, msg, extra) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`);
  if (!ok) failures.push(msg);
};

// --- servers: poll OUR children, never trust a squatter on the port (HARNESS-TRAPS §4) ---
const servers = [];
async function serve(port, extraEnv) {
  const srv = spawn('node', [join(repo, 'scripts', 'serve-game.mjs')], {
    env: { ...process.env, PORT: String(port), GX_BUILD_DIR: BUILD, ...extraEnv },
    cwd: repo, stdio: ['ignore', 'ignore', 'pipe'],
  });
  let died = '';
  srv.on('exit', (c) => { died = `serve-game.mjs on :${port} exited early (code ${c})`; });
  srv.stderr.on('data', (d) => { const s = String(d); if (/error|missing|not found/i.test(s)) process.stderr.write(`[serve:${port}] ${s}`); });
  servers.push(srv);
  for (let i = 0; i < 100 && !died; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/`, { method: 'HEAD' }); if (r.ok || r.status === 404) return true; } catch {}
    await sleep(200);
  }
  console.error(`FAIL: ${died || `server never came up on :${port}`}`);
  return false;
}
const shutdown = async (code) => { for (const s of servers) { try { s.kill('SIGKILL'); } catch {} } process.exit(code); };
process.on('exit', () => { for (const s of servers) { try { s.kill('SIGKILL'); } catch {} } });

if (!(await serve(PORT, {}))) await shutdown(1);
if (!(await serve(PORT + 1, { MAP: 'Maps\\Alpine Assault.map' }))) await shutdown(1);

const chromePath = existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
const browser = await chromium.launch({
  headless: true, executablePath: chromePath,
  args: chromePath
    ? ['--use-gl=angle', `--use-angle=${process.env.GX_ANGLE || 'gl'}`, '--ignore-gpu-blocklist', '--enable-gpu', '--no-sandbox', '--disable-dev-shm-usage']
    : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
console.log(`browser: ${chromePath ? `google-chrome, ANGLE ${process.env.GX_ANGLE || 'gl'} (GX_ANGLE=vulkan to switch)` : 'playwright chromium (SwiftShader)'}`);

// --- pixel oracle: mean/stddev luminance of a patch of the GAME CANVAS around a canvas-pixel
// coordinate. Screenshot the clip, decode it in a blank page (no PNG dependency here, same trick as
// pixel-proof.mjs). Canvas px -> page px through the canvas's CSS box, since fit() scales it.
async function samplePatch(page, cx, cy, half = 6) {
  const box = await page.evaluate(() => { const r = document.getElementById('canvas').getBoundingClientRect(); const cv = document.getElementById('canvas'); return { x: r.x, y: r.y, w: r.width, h: r.height, bw: cv.width, bh: cv.height }; });
  const px = box.x + cx * box.w / box.bw, py = box.y + cy * box.h / box.bh;
  const clip = { x: Math.round(px - half), y: Math.round(py - half), width: 2 * half, height: 2 * half };
  const png = await page.screenshot({ clip });
  const scratch = await page.context().newPage();
  try {
    return await scratch.evaluate(async (dataUrl) => {
      const img = new Image(); img.src = dataUrl; await img.decode();
      const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
      const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
      let n = 0, sum = 0, sq = 0, r = 0, g = 0, b = 0;
      for (let i = 0; i < d.length; i += 4) { const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; sum += l; sq += l * l; r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
      const mean = sum / n; return { mean, std: Math.sqrt(Math.max(0, sq / n - mean * mean)), rgb: [r / n, g / n, b / n].map(Math.round), n };
    }, 'data:image/png;base64,' + png.toString('base64'));
  } finally { await scratch.close(); }
}
// The SOLO PLAY button's flat interior, off-centre so the label text is not in the patch.
// The pixel oracles are the whole point of this gate (a menu can be geometrically correct and
// invisible -- the 2026-08-28 transition-orphan bug). A missing layout must FAIL, not silently
// downgrade the oracle to a no-op, or ci.sh would print ALL GREEN with the picture unguarded.
// Same hard-fail contract as skirmish-resize-test.mjs.
const WND = join(repo, 'build', 'asset-work', 'wnd', 'MainMenu.wnd');
const QWND_PATH = join(repo, 'build', 'asset-work', 'wnd-all', 'Window', 'Menus', 'QuitMenu.wnd');
for (const w of [WND, QWND_PATH]) {
  if (!existsSync(w)) {
    console.error(`missing ${w} -- extract the layouts first (see save-load-test.mjs header for the bigtool recipe). ` +
      `This gate's menu-visibility oracle cannot run without it, and a skipped oracle is worse than a red one.`);
    for (const s of servers) { try { s.kill('SIGKILL'); } catch {} }
    process.exit(2);
  }
}
const soloPlay = parseWnd(WND).get('ButtonSinglePlayer');
// A button's flat fill is DARK, FLAT and NEUTRAL (r~g~b). Terrain and water fail at least one of the
// three: sand/rock are bright, water is dark-ish but blue-dominant, grass is green-dominant. The
// neutrality test is what lets the mean threshold sit comfortably above the fill's measured range
// (7..40 across runs -- it varies with the shell map's ambient light bleeding through the panel).
const MENU_DARK = { maxMean: 70, maxStd: 12, maxChroma: 16 };
const isButtonFill = (smp) => smp.mean < MENU_DARK.maxMean && smp.std < MENU_DARK.maxStd &&
  (Math.max(...smp.rgb) - Math.min(...smp.rgb)) < MENU_DARK.maxChroma;
async function menuVisible(st) {
  const g = await st.geom();
  const c = toCanvas({ x: soloPlay.x + soloPlay.w * 0.12, y: soloPlay.y + soloPlay.h / 2, resW: soloPlay.resW, resH: soloPlay.resH }, g.bw, g.bh);
  const s = await samplePatch(st.page, c.x, c.y);
  return { ok: isButtonFill(s), why: `patch @canvas(${c.x},${c.y}) mean=${s.mean.toFixed(1)} std=${s.std.toFixed(1)} rgb=${s.rgb}` };
}
// Same oracle for the ESC menu's RETURN TO GAME button (QuitMenu.wnd), which QuitMenu.cpp builds once
// and caches for the session -- the "esc menu is misplaced after fullscreen -> window" report.
const quitReturn = parseWnd(QWND_PATH).get('ButtonReturn');
async function quitMenuVisible(st) {
  const g = await st.geom();
  const c = toCanvas({ x: quitReturn.x + quitReturn.w * 0.12, y: quitReturn.y + quitReturn.h / 2, resW: quitReturn.resW, resH: quitReturn.resH }, g.bw, g.bh);
  const s = await samplePatch(st.page, c.x, c.y);
  return { ok: isButtonFill(s), why: `patch @canvas(${c.x},${c.y}) mean=${s.mean.toFixed(1)} std=${s.std.toFixed(1)} rgb=${s.rgb}` };
}
// Poll: the fresh menu fades in over a second or two after a rebuild.
async function waitMenuVisible(st, ms = 8000) {
  const dl = Date.now() + ms; let r = await menuVisible(st);
  while (Date.now() < dl && r.ok === false) { await sleep(500); r = await menuVisible(st); }
  return r;
}
let menuOracleArmed = false;

// --- one instrumented page per server ---
async function openPage(port) {
  const V0 = { width: 1280, height: 800 };
  const ctx = await browser.newContext({ viewport: V0, deviceScaleFactor: 1 });
  // The page's GPU-backend banner (web/gl-backend.js) is page chrome over the canvas, and these
  // oracles screenshot the PAGE: at the 600x400 step it covers the SOLO PLAY patch, so the gate read
  // the banner's amber (rgb 65,50,26) as "menu missing" whenever Chrome ran on its OpenGL backend --
  // every run since the banner moved to the top edge on 2026-09-03. Mark it dismissed, as its own
  // Dismiss button does; the banner itself is gated by gl-backend-test.
  await ctx.addInitScript(() => { try { localStorage.setItem('gx-gl-hint-dismissed', '1'); } catch (e) {} });
  const page = await ctx.newPage();
  // Wrap Module.printErr the moment the page assigns Module -- before the engine script runs. The
  // Emscripten glue re-assigns the SAME object (`var Module = typeof Module != 'undefined' ?
  // Module : {}`), which fires the setter again; the marker keeps it from wrapping twice.
  await page.addInitScript(() => {
    let mod;
    Object.defineProperty(window, 'Module', {
      configurable: true, enumerable: true,
      get() { return mod; },
      set(v) {
        mod = v;
        if (v && typeof v === 'object' && !v.__gxErrWrapped) {
          v.__gxErrWrapped = true;
          const orig = v.printErr;
          v.printErr = function (t) {
            if (/Shell::doPush\(\) called with layoutFile/.test(t)) console.log('[gxshell] ' + t);
            if (orig) orig(t);
          };
        }
      },
    });
  });
  const st = { page, frames: [], pushes: [], aborts: [], t0: Date.now() };
  page.on('console', (m) => {
    const t = m.text();
    if (t.startsWith('[gxotel] ')) {
      try { const r = JSON.parse(t.slice(9)); if (r.n === 'logic.frame') st.frames.push(r.v); } catch {}
    } else if (t.startsWith('[gxshell] ')) {
      st.pushes.push(t.slice(10));
    }
    if (/proxy_async|abort\(|Aborted|RuntimeError/i.test(t)) st.aborts.push(t);
  });
  page.on('pageerror', (e) => st.aborts.push('pageerror: ' + e.message));
  st.geom = () => page.evaluate(() => {
    const cv = document.getElementById('canvas');
    return { bw: cv.width, bh: cv.height, vw: innerWidth, vh: innerHeight, fs: document.fullscreenElement ? (document.fullscreenElement.id || document.fullscreenElement.tagName) : null };
  });
  st.waitBacking = async (w, h, ms = 8000) => {
    const dl = Date.now() + ms;
    let g = await st.geom();
    while (Date.now() < dl && !(g.bw === w && g.bh === h)) { await sleep(200); g = await st.geom(); }
    return g;
  };
  st.mainMenuPushes = () => st.pushes.filter((l) => /MainMenu\.wnd/.test(l)).length;
  st.monotonic = (from) => { const s = st.frames.slice(from); for (let i = 1; i < s.length; i++) if (s[i] < s[i - 1]) return { from: s[i - 1], to: s[i] }; return null; };
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 60000 });
  return st;
}

// ======================= A. the shell (main menu) =======================
console.log(`\nA. main menu on :${PORT} (${BUILD})`);
const A = await openPage(PORT);
{
  const dl = Date.now() + BOOT_MS; let g = null;
  while (Date.now() < dl) { g = await A.geom().catch(() => null); if (g && g.bw === g.vw && g.bh === g.vh) break; g = null; await sleep(500); }
  check(!!g, 'A0 booted: SDL sized the canvas to the 1280x800 viewport', JSON.stringify(await A.geom().catch(() => null)));
  if (!g) { await browser.close(); await shutdown(1); }
  await sleep(10000);   // shell map + menu settle; the boot's own MainMenu push lands here
}
console.log(`  boot: ${A.mainMenuPushes()} MainMenu push(es) during boot (expected 1)`);
await revealMenu(A.page);
await A.page.screenshot({ path: join(OUT, 'A0-menu-boot.png') });
{
  const r = await waitMenuVisible(A);
  menuOracleArmed = r.ok === true;
  check(r.ok !== false, 'A0 menu-visibility oracle calibrates on the boot screenshot (SOLO PLAY interior is flat dark)', r.why);
  if (r.ok === null) console.log(`  note: menu-visibility oracle inconclusive -- ${r.why}`);
  else console.log(`  menu oracle: ${r.why}`);
}
// The main menu boots hidden and reveals on the first pointer movement of more than 20 px
// (MainMenu.cpp, as in the original game). Before the 2026-11 upstream merge it was already showing at
// boot here; afterwards it waits for that movement, so the boot-time checks supply it, the way a
// player's first mouse move does. Sweeps the left side of the canvas, away from the menu panel.
async function revealMenu(page) {
  const b = await page.evaluate(() => { const r = document.getElementById('canvas').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  await page.mouse.move(b.x + b.w * 0.15, b.y + b.h * 0.5);
  await page.mouse.move(b.x + b.w * 0.30, b.y + b.h * 0.6, { steps: 6 });
  await sleep(3000);   // the reveal transition
}
const checkMenu = async (st, label) => {
  const r = await waitMenuVisible(st);
  if (!menuOracleArmed) { console.log(`  skip  ${label} (oracle not armed) ${r.why}`); return; }
  check(r.ok === true, `${label} the main menu is visible after the rebuild`, r.why);
};

// A1: a plain windowed resize now re-renders at the new resolution (the rejected contract inverted)
{
  const p0 = A.mainMenuPushes(), f0 = A.frames.length;
  await A.page.setViewportSize({ width: 1600, height: 1200 });
  const g = await A.waitBacking(1600, 1200);
  check(g.bw === 1600 && g.bh === 1200, 'A1 plain windowed resize 1600x1200 -> the backing follows the viewport', `backing ${g.bw}x${g.bh}`);
  await sleep(2500);   // any late duplicate rebuild would land here
  check(A.mainMenuPushes() - p0 === 1, 'A1 exactly one shell rebuild for one settled resize', `${A.mainMenuPushes() - p0} MainMenu pushes`);
  check(!A.monotonic(f0), 'A1 the shell map kept running (no logic.frame rewind)', JSON.stringify(A.monotonic(f0)));
  await checkMenu(A, 'A1');
  await A.page.screenshot({ path: join(OUT, 'A1-menu-1600x1200.png') });
}

// A2: a drag = a burst of resize events -> ONE rebuild once it settles (debounce)
{
  const p0 = A.mainMenuPushes();
  for (const [w, h] of [[1500, 900], [1520, 920], [1540, 940], [1560, 960], [1600, 1000]]) {
    await A.page.setViewportSize({ width: w, height: h });
    await sleep(40);
  }
  const g = await A.waitBacking(1600, 1000);
  check(g.bw === 1600 && g.bh === 1000, 'A2 burst of 5 resizes settles at the last size (1600x1000, inside the band)', `backing ${g.bw}x${g.bh}`);
  await sleep(2500);
  check(A.mainMenuPushes() - p0 === 1, 'A2 the burst produced exactly ONE shell rebuild (debounced), not one per event', `${A.mainMenuPushes() - p0} MainMenu pushes`);
  await checkMenu(A, 'A2');
}

// A3: ultrawide clamps to the 16:9 ceiling (h*16/9); tiny clamps up to the engine's floor,
// DEFAULT_DISPLAY_WIDTH x DEFAULT_DISPLAY_HEIGHT in Core GameDefines.h. Read from the header, not
// hardcoded: the fork carried 1024x768 until the 2026-11 upstream merge restored the original
// game's 800x600, and a hardcoded copy turned that into a false failure.
const gameDefines = readFileSync(join(repo, 'engine', 'GeneralsX', 'Core', 'GameEngine', 'Include', 'Common', 'GameDefines.h'), 'utf8');
const FLOOR_W = Number((gameDefines.match(/#define\s+DEFAULT_DISPLAY_WIDTH\s+(\d+)/) || [])[1]);
const FLOOR_H = Number((gameDefines.match(/#define\s+DEFAULT_DISPLAY_HEIGHT\s+(\d+)/) || [])[1]);
if (!(FLOOR_W > 0 && FLOOR_H > 0)) { console.error('could not read DEFAULT_DISPLAY_WIDTH/HEIGHT from GameDefines.h'); process.exit(2); }
{
  await A.page.setViewportSize({ width: 2560, height: 1080 });
  const g = await A.waitBacking(1920, 1080);
  check(g.bw === 1920 && g.bh === 1080, 'A3 ultrawide 2560x1080 -> 1920x1080 (16:9 ceiling, never stretched)', `backing ${g.bw}x${g.bh}`);
  await A.page.setViewportSize({ width: 600, height: 400 });
  const t = await A.waitBacking(FLOOR_W, FLOOR_H);
  check(t.bw === FLOOR_W && t.bh === FLOOR_H, `A3 tiny 600x400 -> ${FLOOR_W}x${FLOOR_H} (engine floor; CSS scales the canvas down)`, `backing ${t.bw}x${t.bh}`);
  await checkMenu(A, 'A3');
}

// A3b: a mouse move starts the menu's own reveal transition (MainMenu.cpp: "MainMenuDefaultMenu"
// on a >20 px move); a resize landing while that group is mid-flight used to leave the fresh menu
// hidden for good (the group held pointers to the destroyed windows and never finished). The
// engine must now defer the rebuild until TheShell->isAnimFinished().
{
  const p0 = A.mainMenuPushes();
  const box = await A.page.locator('#canvas').boundingBox();
  await A.page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
  await A.page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.6, { steps: 4 });
  await sleep(60);
  await A.page.setViewportSize({ width: 1400, height: 1050 });
  const g = await A.waitBacking(1400, 1050);
  check(g.bw === 1400 && g.bh === 1050, 'A3b resize right after a mouse move still re-resolves (1400x1050)', `backing ${g.bw}x${g.bh}`);
  await sleep(2500);
  check(A.mainMenuPushes() - p0 === 1, 'A3b exactly one shell rebuild (deferred past the reveal animation, not skipped)', `${A.mainMenuPushes() - p0} MainMenu pushes`);
  await checkMenu(A, 'A3b');
  await A.page.screenshot({ path: join(OUT, 'A3b-menu-after-mouse-move.png') });
}

// A4: the real ⛶ path. Headless Chrome grants fullscreen on <html> (fullscreenElement = HTML,
// the element SDL does NOT match against its canvas id -- so SDL never auto-fills the canvas
// here, measured 2026-08-28) but has no screen to grow into, so the viewport is driven explicitly.
{
  const p0 = A.mainMenuPushes();
  await A.page.click('#gxfs').catch(() => {});
  await sleep(500);
  const fs = (await A.geom()).fs;
  await A.page.setViewportSize({ width: 1920, height: 1200 });
  const g = await A.waitBacking(1920, 1200);
  check(g.bw === 1920 && g.bh === 1200, `A4 ⛶ (fullscreenElement=${fs}) + 1920x1200 -> native 16:10 backing`, `backing ${g.bw}x${g.bh}`);
  await sleep(2500);
  check(A.mainMenuPushes() - p0 === 1, 'A4 fullscreenchange + resize coalesced into ONE rebuild', `${A.mainMenuPushes() - p0} MainMenu pushes`);
  await checkMenu(A, 'A4');
  await A.page.screenshot({ path: join(OUT, 'A4-menu-fullscreen-1920x1200.png') });
  await A.page.evaluate(() => document.exitFullscreen()).catch(() => {});
  await sleep(1500);
}
check(A.aborts.length === 0, 'A  no engine aborts / page errors at the menu', A.aborts.slice(0, 2).join(' | '));
await A.page.context().close();

// ======================= A5. HiDPI: device pixels, not CSS pixels =======================
// A devicePixelRatio-2 page at 1280x800 CSS must boot with a 2560x1600 backing (SDL3Main.cpp) and
// follow a resize at 2x too (game-keys.js); fit() CSS-scales it back to the viewport, so the CSS box
// stays 1280x800. `?dpr=1` is the escape hatch and must force CSS pixels.
console.log(`\nA5. HiDPI (deviceScaleFactor 2) on :${PORT}`);
{
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const page2 = await ctx2.newPage();
  const geom2 = () => page2.evaluate(() => { const cv = document.getElementById('canvas'); const r = cv.getBoundingClientRect(); return { bw: cv.width, bh: cv.height, cw: Math.round(r.width), ch: Math.round(r.height), dpr: devicePixelRatio }; });
  await page2.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 60000 });
  const dl = Date.now() + BOOT_MS; let g = null;
  while (Date.now() < dl) { g = await geom2().catch(() => null); if (g && g.bw >= 2000) break; g = null; await sleep(500); }
  check(!!g && g.bw === 2560 && g.bh === 1600, 'A5 dpr=2 boots with a 2560x1600 backing for a 1280x800 CSS viewport', JSON.stringify(g));
  if (g) {
    await sleep(3000);
    g = await geom2();
    check(g.cw === 1280 && g.ch === 800, 'A5 fit() CSS-scales the 2x backing back to the 1280x800 viewport', `css ${g.cw}x${g.ch}`);
    await page2.setViewportSize({ width: 1400, height: 900 });
    const dl2 = Date.now() + 8000; let h = await geom2();
    while (Date.now() < dl2 && !(h.bw === 2800 && h.bh === 1800)) { await sleep(200); h = await geom2(); }
    check(h.bw === 2800 && h.bh === 1800, 'A5 a resize to 1400x900 CSS re-resolves at 2800x1800 device pixels', `backing ${h.bw}x${h.bh}`);
    // The device-pixel resolution must be an enumerated SDK mode too, or the 16-bit fallback makes
    // the scene black (it did, at every dpr != 1, from 14:29 to 16:5x on 2026-08-28 -- this section
    // passed on geometry alone). Sample the left-centre of the CANVAS (page coords are CSS px).
    await sleep(6000);
    const scene = await samplePatch(page2, 700, 900, 40);   // canvas px at 2800x1800: left-centre of the 3D scene
    check(scene.mean > 25 || scene.std > 8, 'A5 the 3D shell map renders at dpr 2 (not a black scene from a 16-bit fallback)', `scene patch mean=${scene.mean.toFixed(1)} std=${scene.std.toFixed(1)}`);
    await page2.screenshot({ path: join(OUT, 'A5-dpr2.png') });
  }
  await ctx2.close();
  const ctx3 = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const page3 = await ctx3.newPage();
  await page3.goto(`http://127.0.0.1:${PORT}/?dpr=1`, { waitUntil: 'load', timeout: 60000 });
  const dl3 = Date.now() + BOOT_MS; let g3 = null;
  while (Date.now() < dl3) { g3 = await page3.evaluate(() => { const cv = document.getElementById('canvas'); return { bw: cv.width, bh: cv.height }; }).catch(() => null); if (g3 && g3.bw >= 1000) break; g3 = null; await sleep(500); }
  check(!!g3 && g3.bw === 1280 && g3.bh === 800, 'A5 ?dpr=1 forces CSS pixels on a dpr=2 screen (1280x800 backing)', JSON.stringify(g3));
  await ctx3.close();
}

// ======================= A6. a 21:9 viewport boots clamped =======================
// SDL3Main.cpp used to pass the raw viewport as -xres/-yres: a 21:9 screen booted at 21:9 and snapped
// to 16:9 on the first resize (user report). Boot must apply the same band clamp the resize path does.
console.log(`\nA6. ultrawide boot on :${PORT}`);
{
  const ctx6 = await browser.newContext({ viewport: { width: 2560, height: 1080 }, deviceScaleFactor: 1 });
  const page6 = await ctx6.newPage();
  await page6.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 60000 });
  const dl = Date.now() + BOOT_MS; let g = null;
  while (Date.now() < dl) { g = await page6.evaluate(() => { const cv = document.getElementById('canvas'); const r = cv.getBoundingClientRect(); return { bw: cv.width, bh: cv.height, cw: Math.round(r.width), ch: Math.round(r.height), left: Math.round(r.left) }; }).catch(() => null); if (g && g.bh === 1080 && g.bw >= 1900) break; g = null; await sleep(500); }
  check(!!g && g.bw === 1920 && g.bh === 1080, 'A6 a 2560x1080 (21:9) viewport BOOTS at 1920x1080 -- clamped, not snapped later', JSON.stringify(g));
  if (g) {
    await sleep(10000);   // shell map + menu settle
    g = await page6.evaluate(() => { const cv = document.getElementById('canvas'); const r = cv.getBoundingClientRect(); return { cw: Math.round(r.width), ch: Math.round(r.height), left: Math.round(r.left) }; });
    check(g.cw === 1920 && g.left === 320, 'A6 fit() letterboxes the 16:9 backing centred in the 21:9 viewport', JSON.stringify(g));
    // The boot-clamped resolution must be a mode the SDK enumerates, or DX8Wrapper falls back to a
    // 16-bit backbuffer (alpha stripped -> black squares) and the 3D scene renders into the wrong
    // viewport (black behind the menu, HUD misplaced) -- the 2026-08-28 21:9 report. Two oracles
    // that cannot pass on that failure: the SOLO PLAY fill (menu drawn at the right place) and the
    // 3D shell map actually showing through the left half of the canvas (not black).
    await revealMenu(page6);
    const st6 = { page: page6, geom: () => page6.evaluate(() => { const cv = document.getElementById('canvas'); return { bw: cv.width, bh: cv.height }; }) };
    const r = await waitMenuVisible(st6);
    if (menuOracleArmed) check(r.ok === true, 'A6 the main menu is visible at its clamped position', r.why);
    const scene = await samplePatch(page6, 480, 540, 60);   // 120x120 patch, left-centre of the 1920x1080 canvas
    check(scene.mean > 25 || scene.std > 8, 'A6 the 3D shell map renders behind the menu (not a black scene)', `scene patch mean=${scene.mean.toFixed(1)} std=${scene.std.toFixed(1)}`);
    await page6.screenshot({ path: join(OUT, 'A6-ultrawide-boot.png') });
  }
  await ctx6.close();
}

// ======================= B. mid-match =======================
console.log(`\nB. skirmish on :${PORT + 1}`);
const B = await openPage(PORT + 1);
{
  const dl = Date.now() + BOOT_MS;
  while (B.frames.length < 60 && Date.now() < dl) await sleep(2000);
  check(B.frames.length >= 60, `B0 a skirmish is running (${B.frames.length} logic.frame samples, latest ${B.frames.at(-1)})`);
  if (B.frames.length < 60) { await browser.close(); await shutdown(1); }
  await sleep(3000);
}
await B.page.screenshot({ path: join(OUT, 'B0-match-before.png') });
// Open and close the ESC menu ONCE at 1280x800 so QuitMenu.cpp's cached layout exists at the old
// resolution -- the precondition for the misplacement. (At the same resolution the stale cache
// happens to fit, which is how a first repro of this missed it.)
{
  await B.page.keyboard.press('Escape'); await sleep(2500);
  const r = await quitMenuVisible(B);
  check(r.ok !== false, 'B0 ESC menu opens at 1280x800 (oracle calibrates on it)', r.why);
  await B.page.screenshot({ path: join(OUT, 'B0b-esc-1280x800.png') });
  await B.page.keyboard.press('Escape'); await sleep(2000);
}
{
  const p0 = B.mainMenuPushes(), f0 = B.frames.length;
  await B.page.setViewportSize({ width: 1600, height: 1200 });
  const g = await B.waitBacking(1600, 1200);
  check(g.bw === 1600 && g.bh === 1200, 'B1 mid-match resize 1600x1200 -> the backing follows', `backing ${g.bw}x${g.bh}`);
  await sleep(10000);
  await B.page.screenshot({ path: join(OUT, 'B1-match-after-1600x1200.png') });
  check(B.mainMenuPushes() - p0 === 0,
    'B1 the shell was NOT rebuilt mid-match (no MainMenu.wnd re-push -> MainMenuInit -> showShellMap -> exitGame can never run)',
    `${B.mainMenuPushes() - p0} MainMenu pushes after the resize`);
  check(!B.monotonic(f0), 'B1 the match kept running (logic.frame monotonic, no new game world)', JSON.stringify(B.monotonic(f0)));
  const adv = B.frames.at(-1) - B.frames[f0];
  check(adv > 100, `B1 the simulation advanced after the resize (${adv} logic frames in ~12 s)`);
  // ESC again at the NEW resolution: the cached layout must have been rebuilt, not reused.
  await B.page.keyboard.press('Escape'); await sleep(2500);
  const rq = await quitMenuVisible(B);
  check(rq.ok !== false, 'B1 the ESC menu opens at its 1600x1200 position after the resize (cached layout was rebuilt)', rq.why);
  await B.page.screenshot({ path: join(OUT, 'B1b-esc-1600x1200.png') });
  await B.page.keyboard.press('Escape'); await sleep(2000);
  await B.page.setViewportSize({ width: 1280, height: 800 });
  const g2 = await B.waitBacking(1280, 800);
  check(g2.bw === 1280 && g2.bh === 800, 'B2 resizing back mid-match follows too', `backing ${g2.bw}x${g2.bh}`);
  await sleep(3000);
  check(B.mainMenuPushes() - p0 === 0, 'B2 still no shell rebuild mid-match', `${B.mainMenuPushes() - p0} MainMenu pushes`);
  await B.page.screenshot({ path: join(OUT, 'B2-match-back-1280x800.png') });
}
check(B.aborts.length === 0, 'B  no engine aborts / page errors in the match', B.aborts.slice(0, 2).join(' | '));
console.log('  NOTE: whether the rebuilt HUD is laid out correctly is a visual judgement -- compare ' +
  `${join(OUT, 'B0-match-before.png')} with B1/B2. No pixel oracle is claimed for it here.`);

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: render resolution follows the viewport without resetting the game — ` +
  `${failures.length} failing check(s); shots in ${OUT}`);
await browser.close();
await shutdown(failures.length ? 1 : 0);
