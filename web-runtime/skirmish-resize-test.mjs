// SPDX-License-Identifier: GPL-3.0-or-later
// A skirmish started THROUGH THE MENU survives a resize. This closes the gap resize-resolution-test
// cannot: its match half boots with `-file <map>`, which sets TheGlobalData->m_initialFile, and
// Shell::showShellMap() returns early whenever that is set -- so the pass-3 regression's actual
// consequence (MainMenuInit -> showShellMap(TRUE) -> TheGameLogic->exitGame(): the player's match
// torn down, the shell map loaded) could never be observed there, only its cause (the MainMenu.wnd
// re-push). Here the game is started the way a player starts it -- SOLO PLAY -> SKIRMISH -> START,
// via CDP clicks at .wnd-derived coordinates -- so m_initialFile is empty and exitGame WOULD fire if
// the shell were ever rebuilt mid-match.
//
// Oracles:
//   * match START = the logic.frame gauge stepping BACKWARDS (the shell map's world is replaced by
//     the match's; mp-lobby-n's established signature) and then advancing. Without it the harness
//     is not in a match and says so instead of passing on the menu.
//   * after the resize: NO further backwards step (a second one would be the shell map coming back
//     = exitGame ran), the counter keeps advancing, no MainMenu.wnd re-push, the backing followed
//     the viewport, no aborts.
// Screenshots at every stage for the eye (menu, skirmish setup, match, after resize).
//
// Real GPU (google-chrome, ANGLE GL): a GUI-driven skirmish on SwiftShader is too slow to be fair.
// Serves build/wasm-engine-release on PORT (GX_BUILD_DIR overrides), no MAP.
// Usage: node web-runtime/skirmish-resize-test.mjs        (shots in $OUT, default /tmp/skirmish-resize)
import { spawn } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { parseWnd, toCanvas } from '../scripts/wnd-coords.mjs';
import { clickAt } from '../scripts/cdp-input.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8197);
const BUILD = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
const BOOT_MS = Number(process.env.BOOT_MS || 240000);
const MATCH_MS = Number(process.env.MATCH_MS || 180000);
const OUT = process.env.OUT || '/tmp/skirmish-resize';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (ok, msg, extra) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`); if (!ok) failures.push(msg); };

const WND = join(repo, 'build', 'asset-work', 'wnd-all', 'Window', 'Menus');
for (const f of ['MainMenu.wnd', 'SkirmishGameOptionsMenu.wnd']) {
  if (!existsSync(join(WND, f))) {
    console.error(`missing ${join(WND, f)} -- extract the layouts first (see save-load-test.mjs header for the bigtool recipe)`);
    process.exit(2);
  }
}
const mainMenu = parseWnd(join(WND, 'MainMenu.wnd'));
const skirmishMenu = parseWnd(join(WND, 'SkirmishGameOptionsMenu.wnd'));
// Centre of a gadget in canvas pixels. The shell scales 800x600 layouts proportionally to the
// canvas (no pillarbox in this build -- measured against MainMenu screenshots at 1280x800 and
// 1600x1200 on 2026-08-28), and at boot the canvas CSS box IS the viewport at (0,0), so canvas
// pixels are page pixels until the first resize.
const centre = (gadgets, name, bw, bh) => {
  const g = gadgets.get(name);
  if (!g) throw new Error(`gadget ${name} not in layout`);
  return toCanvas({ x: g.x + g.w / 2, y: g.y + g.h / 2, resW: g.resW, resH: g.resH }, bw, bh);
};

// --- server (poll our own child; HARNESS-TRAPS §4) ---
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
const VW = Number(process.env.VW || 1280), VH = Number(process.env.VH || 800);   // VW/VH: boot viewport (e.g. 2560x1080 for a 21:9 window, which boots clamped + letterboxed)
const ctx = await browser.newContext({ viewport: { width: VW, height: VH }, deviceScaleFactor: 1 });
// The page's GPU-backend banner (web/gl-backend.js) is page chrome over the canvas, and these
// oracles screenshot the PAGE: at the 600x400 step it covers the SOLO PLAY patch, so the gate read
// the banner's amber (rgb 65,50,26) as "menu missing" whenever Chrome ran on its OpenGL backend --
// every run since the banner moved to the top edge on 2026-09-03. Mark it dismissed, as its own
// Dismiss button does; the banner itself is gated by gl-backend-test.
await ctx.addInitScript(() => { try { localStorage.setItem('gx-gl-hint-dismissed', '1'); } catch (e) {} });
const page = await ctx.newPage();
await page.addInitScript(() => {   // engine stderr -> console, for the Shell::doPush oracle (see resize-resolution-test.mjs)
  let mod;
  Object.defineProperty(window, 'Module', { configurable: true, enumerable: true, get() { return mod; }, set(v) { mod = v;
    if (v && typeof v === 'object' && !v.__gxErrWrapped) { v.__gxErrWrapped = true; const o = v.printErr;
      v.printErr = function (t) { if (/Shell::doPush\(\) called with layoutFile/.test(t)) console.log('[gxshell] ' + t); if (o) o(t); }; } } });
});
const frames = [], pushes = [], aborts = [];
page.on('console', (m) => { const t = m.text();
  if (t.startsWith('[gxotel] ')) { try { const r = JSON.parse(t.slice(9)); if (r.n === 'logic.frame') frames.push(r.v); } catch {} }
  else if (t.startsWith('[gxshell] ')) pushes.push(t.slice(10));
  if (/proxy_async|abort\(|Aborted|RuntimeError/i.test(t)) aborts.push(t); });
page.on('pageerror', (e) => aborts.push('pageerror: ' + e.message));
const geom = () => page.evaluate(() => { const cv = document.getElementById('canvas'); return { bw: cv.width, bh: cv.height, vw: innerWidth, vh: innerHeight }; });
const mainMenuPushes = () => pushes.filter((l) => /MainMenu\.wnd/.test(l)).length;
const rewinds = (from) => { const out = []; const s = frames.slice(from); for (let i = 1; i < s.length; i++) if (s[i] < s[i - 1]) out.push({ from: s[i - 1], to: s[i], at: from + i }); return out; };

// CDP for the click helper: clickAt(send, sessionId, x, y) with send(method, params, sessionId).
const cdp = await ctx.newCDPSession(page);
const send = (method, params) => cdp.send(method, params);

console.log(`booting the shell on :${PORT} (${BUILD})`);
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 60000 });
{
  const dl = Date.now() + BOOT_MS; let g = null;
  while (Date.now() < dl) { g = await geom().catch(() => null); if (g && g.bh === g.vh && g.bw >= 1000) break; g = null; await sleep(500); }
  check(!!g, `booted: canvas sized for the ${VW}x${VH} viewport (${g && g.bw}x${g && g.bh})`);
  if (!g) { await browser.close(); process.exit(1); }
  await sleep(12000);   // shell map + main menu settle
}
await page.screenshot({ path: join(OUT, '1-menu.png') });
const g0 = await geom();

// Motion prime: the main menu reveals its buttons on a >20 px mouse move (MainMenu.cpp doShow).
{ const b = await page.locator('#canvas').boundingBox(); for (let i = 0; i < 10; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(b.x + 8 + i * 20), y: Math.round(b.y + b.height - 60) }); await sleep(40); } }
await sleep(1500);

// SOLO PLAY (top level) -> flyout -> SKIRMISH. Same x column; the flyout replaces the list in
// place, hence the approach-from-away nudge clickAt provides (see its approachFrom note).
const box = await page.locator('#canvas').boundingBox();
const toPage = (c) => ({ x: Math.round(box.x + c.x * box.width / g0.bw), y: Math.round(box.y + c.y * box.height / g0.bh) });
const away = [Math.round(box.x + box.width * 0.25), Math.round(box.y + box.height * 0.5)];
const solo = toPage(centre(mainMenu, 'ButtonSinglePlayer', g0.bw, g0.bh));
await clickAt(send, undefined, solo.x, solo.y, { approachFrom: away });
await sleep(2000);
await page.screenshot({ path: join(OUT, '2-solo-flyout.png') });
const skirmish = toPage(centre(mainMenu, 'ButtonSkirmish', g0.bw, g0.bh));
await clickAt(send, undefined, skirmish.x, skirmish.y, { approachFrom: away });
await sleep(3000);
await page.screenshot({ path: join(OUT, '3-skirmish-setup.png') });
const setupPushed = pushes.some((l) => /SkirmishGameOptionsMenu\.wnd/.test(l));
check(setupPushed, 'the Skirmish setup screen was pushed (SOLO PLAY -> SKIRMISH clicks landed)',
  `pushes seen: ${pushes.map((l) => l.replace(/.*layoutFile='([^']+)'.*/, '$1')).join(', ') || '(none)'}`);
if (!setupPushed) { await browser.close(); process.exit(1); }

// START. The default lobby is the local player plus the default map; if this build needs an AI slot
// filled first, the screenshot after the click will still show the setup screen and the match
// oracle below will say so -- rather than this file guessing at slot combo coordinates.
const fBefore = frames.length;
const start = toPage(centre(skirmishMenu, 'ButtonStart', g0.bw, g0.bh));
await clickAt(send, undefined, start.x, start.y, { approachFrom: away });
console.log('  START clicked; waiting for the match (logic.frame must step backwards, then advance)...');
let started = null;
{
  const dl = Date.now() + MATCH_MS;
  while (Date.now() < dl) {
    const rw = rewinds(fBefore);
    if (rw.length && frames.length - rw[0].at > 60) { started = rw[0]; break; }
    await sleep(2000);
  }
}
await page.screenshot({ path: join(OUT, '4-match.png') });
check(!!started, 'a skirmish started through the menu (logic.frame rewound at match start, then advanced 60+ frames)',
  `frames=${frames.length} last=${frames.at(-1)} rewinds=${JSON.stringify(rewinds(fBefore))}`);
if (!started) { await browser.close(); process.exit(1); }
console.log(`  match start: logic.frame ${started.from} -> ${started.to}; now ${frames.at(-1)}`);
await sleep(5000);

// --- the resize, mid-match, started from the menu: m_initialFile is EMPTY here ---
const p0 = mainMenuPushes(), f0 = frames.length;
await page.setViewportSize({ width: 1600, height: 1200 });
{
  const dl = Date.now() + 8000; let g = await geom();
  while (Date.now() < dl && !(g.bw === 1600 && g.bh === 1200)) { await sleep(200); g = await geom(); }
  check(g.bw === 1600 && g.bh === 1200, 'mid-match resize 1600x1200 -> the backing follows', `backing ${g.bw}x${g.bh}`);
}
await sleep(15000);   // long enough for a shell-map reload to have shown up as a second rewind
await page.screenshot({ path: join(OUT, '5-match-after-resize.png') });
const rwAfter = rewinds(f0);
check(rwAfter.length === 0, 'the match is STILL the same game world (no second logic.frame rewind = exitGame never ran)', JSON.stringify(rwAfter));
check(frames.at(-1) - frames[f0] > 150, `the match kept simulating after the resize (+${frames.at(-1) - frames[f0]} logic frames in ~15 s)`);
check(mainMenuPushes() - p0 === 0, 'no MainMenu.wnd re-push mid-match', `${mainMenuPushes() - p0} pushes`);
check(aborts.length === 0, 'no engine aborts / page errors', aborts.slice(0, 2).join(' | '));
console.log(`  NOTE: HUD layout after the resize is a visual judgement -- ${join(OUT, '5-match-after-resize.png')}`);

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: a menu-started skirmish survives a resize — ${failures.length} failing check(s); shots in ${OUT}`);
await browser.close();
srv.kill();
process.exit(failures.length ? 1 : 0);
