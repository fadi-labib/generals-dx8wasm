// SPDX-License-Identifier: GPL-3.0-or-later
// The lobby's default player name on the web build. The desktop engine seeds a fresh profile's
// skirmish/LAN name from the machine name; on Emscripten that is the hard-coded hostname
// "emscripten", and SkirmishPreferences::write() then PERSISTS it into /gxuser/Skirmish.ini on
// every lobby exit -- so every existing player carries "emscripten" as a saved name and a new
// default alone never reaches them (the user report of 2026-09-03: "I still see emscripten").
// Two things are asserted, on the real game:
//   * a saved "emscripten" is treated as unset and replaced by GX_WEB_DEFAULT_PLAYER ("Commander"
//     in generals-dx8wasm's build-engine.sh);
//   * leaving the lobby writes the replacement back, so the migration happens once and sticks.
// Oracle: /gxuser/Skirmish.ini read through Module.FS after Back, not a screenshot.
// Usage: [GX_BUILD_DIR=build/wasm-engine-release] node web-runtime/player-name-default-test.mjs
import { spawn } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { parseWnd, toCanvas } from '../scripts/wnd-coords.mjs';
import { clickAt } from '../scripts/cdp-input.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8199);
const BUILD = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
const BOOT_MS = Number(process.env.BOOT_MS || 240000);
const EXPECT = process.env.GX_WEB_DEFAULT_PLAYER || 'Commander';
const OUT = process.env.OUT || '/tmp/player-name-default';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (ok, msg, extra) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`); if (!ok) failures.push(msg); return ok; };

const WND = join(repo, 'build', 'asset-work', 'wnd-all', 'Window', 'Menus');
const mainMenu = parseWnd(join(WND, 'MainMenu.wnd'));
const skirmishMenu = parseWnd(join(WND, 'SkirmishGameOptionsMenu.wnd'));
const centre = (gadgets, name, bw, bh) => { const g = gadgets.get(name); if (!g) throw new Error(`gadget ${name} not in layout`);
  return toCanvas({ x: g.x + g.w / 2, y: g.y + g.h / 2, resW: g.resW, resH: g.resH }, bw, bh); };

const srv = spawn('node', [join(repo, 'scripts', 'serve-game.mjs')], { env: { ...process.env, PORT: String(PORT), GX_BUILD_DIR: BUILD, MAP: '' }, cwd: repo, stdio: ['ignore', 'ignore', 'pipe'] });
let died = ''; srv.on('exit', (c) => { died = `serve-game.mjs exited early (code ${c})`; });
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch {} });
{ let ready = false; for (let i = 0; i < 100 && !died; i++) { try { const r = await fetch(`http://127.0.0.1:${PORT}/`, { method: 'HEAD' }); if (r.ok || r.status === 404) { ready = true; break; } } catch {} await sleep(200); }
  if (!ready) { console.error(`FAIL: ${died || 'server never came up'}`); process.exit(1); } }

const chromePath = existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;
const browser = await chromium.launch({ headless: true, executablePath: chromePath,
  args: chromePath ? ['--use-gl=angle', `--use-angle=${process.env.GX_ANGLE || 'gl'}`, '--ignore-gpu-blocklist', '--enable-gpu', '--no-sandbox', '--disable-dev-shm-usage']
                   : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const aborts = []; page.on('pageerror', (e) => aborts.push('pageerror: ' + e.message));
const geom = () => page.evaluate(() => { const cv = document.getElementById('canvas'); return { bw: cv.width, bh: cv.height, vw: innerWidth, vh: innerHeight }; });
const readIni = () => page.evaluate(() => { try { return new TextDecoder().decode(Module.FS.readFile('/gxuser/Skirmish.ini')); } catch (e) { return 'ERR ' + e.message; } });
const url = `http://127.0.0.1:${PORT}/`;
// UserName is stored as the engine's quoted-printable over UTF-16LE code units (Common/System/
// QuotedPrintable.cpp): an alphanumeric byte is written literally, any other byte (the high 0x00 of
// every ASCII char included) as _XX -- the magic byte is '_', NOT '=' (an '=' would also collide
// with the "Key = Value" line format). "emscripten" -> "e_00m_00s_00c_00r_00i_00p_00t_00e_00n_00".
const qpEncode = (str) => [...str].map((ch) => { const cu = ch.charCodeAt(0); const b = [cu & 0xff, cu >> 8];
  return b.map((v) => /[0-9A-Za-z]/.test(String.fromCharCode(v)) ? String.fromCharCode(v) : '_' + v.toString(16).toUpperCase().padStart(2, '0')).join(''); }).join('');
const qpDecode = (enc) => { const bytes = []; for (let i = 0; i < enc.length; i++) { if (enc[i] === '_' && i + 2 < enc.length) { bytes.push(parseInt(enc.slice(i + 1, i + 3), 16)); i += 2; } else bytes.push(enc.charCodeAt(i)); }
  let out = ''; for (let i = 0; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8)); return out; };
const savedUserName = (ini) => { const m = ini.match(/^UserName = (.*)$/m); return m ? qpDecode(m[1].trim()) : null; };
const frames = [], counters = new Map(), pushes = [];
page.on('console', (m) => { const t = m.text();
  if (t.startsWith('[gxotel] ')) { try { const r = JSON.parse(t.slice(9)); if (r.k === 'counter') counters.set(r.n, (counters.get(r.n) || 0) + r.v); } catch {} }
  else if (t.startsWith('[gxshell] ')) pushes.push(t.slice(10).replace(/.*layoutFile='([^']+)'.*/, '$1')); });
const c = (n) => counters.get(n) || 0;
async function landedClick(label, x, y) {
  const b = { wm: c('input.wm_left_down'), used: c('input.wm_left_down_used') };
  await clickAt(send, undefined, x, y, { approachFrom: away });
  await sleep(1500);
  const d = { wm: c('input.wm_left_down') - b.wm, used: c('input.wm_left_down_used') - b.used };
  console.log(`  click ${label} at (${x},${y}): wm +${d.wm}, used +${d.used} (used 1 = a GUI button took it)`);
  return d;
}

// --- pass 1: reach the IDBFS mount, seed the old default as a SAVED name, flush -------------
console.log(`pass 1: seeding /gxuser/Skirmish.ini with "UserName = emscripten" (${BUILD})`);
await page.goto(url, { waitUntil: 'load', timeout: 60000 });
{ let mounted = false; const dl = Date.now() + BOOT_MS;
  while (Date.now() < dl) { if (await page.evaluate(() => typeof window.gxFlushUserData === 'function' && !!(window.Module && Module.FS)).catch(() => false)) { mounted = true; break; } await sleep(1000); }
  if (!check(mounted, '/gxuser mounted (gxFlushUserData + Module.FS present)')) { await browser.close(); process.exit(1); } }
const seedLine = `UserName = ${qpEncode('emscripten')}\n`;
const seeded = await page.evaluate((line) => { Module.FS.writeFile('/gxuser/Skirmish.ini', line); return new TextDecoder().decode(Module.FS.readFile('/gxuser/Skirmish.ini')); }, seedLine);
check(savedUserName(seeded) === 'emscripten', `seed written in the engine's encoding (${seedLine.trim()})`, JSON.stringify(seeded));
await page.evaluate(() => Promise.resolve(window.gxFlushUserData()));
await sleep(2500);

// --- pass 2: reload, open the skirmish lobby, leave it, read the preferences back -----------
console.log('pass 2: reload -> SOLO PLAY -> SKIRMISH -> BACK -> read Skirmish.ini');
await page.addInitScript(() => {   // engine stderr -> console: Shell::doPush lines prove which screen is up
  let mod;
  Object.defineProperty(window, 'Module', { configurable: true, enumerable: true, get() { return mod; }, set(v) { mod = v;
    if (v && typeof v === 'object' && !v.__gxErrWrapped) { v.__gxErrWrapped = true; const o = v.printErr;
      v.printErr = function (t) { if (/Shell::doPush\(\) called with layoutFile/.test(t)) console.log('[gxshell] ' + t); if (o) o(t); }; } } });
});
await page.goto(url, { waitUntil: 'load', timeout: 60000 });
{ const dl = Date.now() + BOOT_MS; let g = null;
  while (Date.now() < dl) { g = await geom().catch(() => null); if (g && g.bh === g.vh && g.bw >= 1000) break; g = null; await sleep(500); }
  if (!check(!!g, 'booted after the reload')) { await browser.close(); process.exit(1); }
  await sleep(12000); }
const before = await readIni();
check(savedUserName(before) === 'emscripten', 'the seeded name survived the reload (persistence works, so the engine really read "emscripten")', JSON.stringify(before));
const cdp = await ctx.newCDPSession(page); const send = (m, p) => cdp.send(m, p);
const g0 = await geom(); const box = await page.locator('#canvas').boundingBox();
const toPage = (c) => ({ x: Math.round(box.x + c.x * box.width / g0.bw), y: Math.round(box.y + c.y * box.height / g0.bh) });
const away = [Math.round(box.x + box.width * 0.25), Math.round(box.y + box.height * 0.5)];
for (let i = 0; i < 10; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + 8 + i * 20), y: Math.round(box.y + box.height - 60) }); await sleep(40); }
await sleep(1500);
const solo = toPage(centre(mainMenu, 'ButtonSinglePlayer', g0.bw, g0.bh)); await landedClick('SOLO PLAY', solo.x, solo.y); await sleep(800);
const skirmish = toPage(centre(mainMenu, 'ButtonSkirmish', g0.bw, g0.bh)); await landedClick('SKIRMISH', skirmish.x, skirmish.y); await sleep(2500);
check(pushes.some((p) => /SkirmishGameOptionsMenu\.wnd/.test(p)), 'the skirmish lobby was pushed', `pushes: ${pushes.join(', ') || '(none)'}`);
await page.screenshot({ path: join(OUT, 'lobby.png') });
// The GPU-backend banner (web/gl-backend.js) sits over the lobby's bottom row on this GPU, and
// its Dismiss button -- the one part of it that takes clicks -- covers BACK TO MAIN MENU at
// 1280x800. Dismiss it the way a player would before clicking through where it was.
const dismissed = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Dismiss'); if (b) { b.click(); return true; } return false; });
if (dismissed) { console.log('  dismissed the GPU-backend banner'); await sleep(500); }
const back = toPage(centre(skirmishMenu, 'ButtonBack', g0.bw, g0.bh));
const dBack = await landedClick('BACK TO MAIN MENU', back.x, back.y);
check(dBack.used === 1, 'the Back click was taken by a GUI button (used +1)', JSON.stringify(dBack));
// SkirmishPreferences::write() runs in the Back handler; give the engine a moment and poll for it.
let after = before; for (let i = 0; i < 20 && after === before; i++) { await sleep(500); after = await readIni(); }
await page.screenshot({ path: join(OUT, 'after-back.png') });
console.log(`  Skirmish.ini after Back (${after === before ? 'UNCHANGED' : 'rewritten'}): UserName = ${JSON.stringify(savedUserName(after))}; keys: ${after.split('\n').map((l) => l.split(' = ')[0]).filter(Boolean).join(',')}`);
check(after !== before, 'leaving the lobby rewrote Skirmish.ini (SkirmishPreferences::write ran)');
check(savedUserName(after) === EXPECT, `a saved "emscripten" was replaced by the default "${EXPECT}" and written back`, `saved UserName = ${JSON.stringify(savedUserName(after))}`);
check(aborts.length === 0, 'no page errors', aborts.slice(0, 2).join(' | '));
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: default player name — ${failures.length} failing check(s); lobby shot in ${OUT}`);
await browser.close(); srv.kill();
process.exit(failures.length ? 1 : 0);
