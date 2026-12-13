// SPDX-License-Identifier: GPL-3.0-or-later
// Firefox smoke gate: the shipped page boots into a running skirmish in Gecko, not just Chromium.
//
// Every other harness here drives Chromium, so a Gecko-only regression (a WebGL2 call Firefox
// rejects, a worker/OffscreenCanvas difference, a COOP/COEP header Firefox reads differently)
// would ship unseen. First run, 2026-11-16, Playwright Firefox 153 on a GTX-class GPU: crossOrigin-
// isolated, WebGL2 on the page AND on an OffscreenCanvas, skirmish live within ~15 s, 30 logic
// frames/s, terrain/base/HUD rendered. The one Gecko-only console line is a single
// "beginQuery: Bad `target`: 0x88bf": dx8wasm's GPU-timer probe (device.cpp gpu_frame_tick)
// asking for EXT_disjoint_timer_query_webgl2, which Firefox does not expose. The probe is built
// to take that one GL error and switch itself off, so it is expected, not a defect.
//
// Oracles: the logic.frame gauge (values, not arrival times -- HARNESS-TRAPS.md §1), the sim rate
// over a 5 s window, a luma-stddev of a real screenshot (decoded in the page, so no image library
// and no reliance on reading back a WebGL canvas), and the absence of aborts/page errors.
//
// Needs: a built engine (GX_BUILD_DIR, default the Release tree), the game data the server packs,
// and Playwright's Firefox:  (cd web-runtime && npx playwright install firefox)
// Usage: node web-runtime/firefox-smoke-test.mjs
import { spawn } from 'node:child_process';
import { firefox } from 'playwright';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENG = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8361);
const BUILD = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
const BOOT_MS = Number(process.env.BOOT_MS || 240000);
const SHOT = process.env.SHOT || '/tmp/firefox-smoke.png';

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const srv = spawn('node', ['scripts/serve-game.mjs'], {
  cwd: ENG,
  env: { ...process.env, PORT: String(PORT), GX_BUILD_DIR: BUILD, MAP: 'Maps\\Alpine Assault.map' },
  stdio: 'ignore',
});
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch {} });
await sleep(1500);

let browser;
try {
  browser = await firefox.launch({ headless: true });
} catch (e) {
  console.error(`FAIL: Playwright Firefox did not launch (${e.message.split('\n')[0]}).\n` +
    '  Install it with:  (cd web-runtime && npx playwright install firefox)');
  process.exit(1);
}
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();

const frames = [];
const fatal = [];
page.on('console', (m) => {
  const t = m.text();
  if (t.startsWith('[gxotel] ')) {
    try { const r = JSON.parse(t.slice(9)); if (r.n === 'logic.frame') frames.push(r.v); } catch { /* partial */ }
    return;
  }
  if (/proxy_async|abort\(|Aborted|RuntimeError|out of memory/i.test(t)) fatal.push(t);
});
page.on('pageerror', (e) => fatal.push('pageerror: ' + e.message));
page.on('crash', () => fatal.push('page crashed'));

console.log(`booting a skirmish in Firefox on http://127.0.0.1:${PORT}/ (${BUILD})`);
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 60000 });

console.log('\n1. the platform the engine needs');
const env = await page.evaluate(() => ({
  ua: navigator.userAgent,
  coi: self.crossOriginIsolated === true,
  sab: typeof SharedArrayBuffer === 'function',
  gl2: !!document.createElement('canvas').getContext('webgl2'),
  ocgl2: (() => { try { return !!new OffscreenCanvas(4, 4).getContext('webgl2'); } catch { return false; } })(),
}));
console.log(`    ${env.ua}`);
check(env.coi, 'the page is crossOriginIsolated (COOP/COEP honoured)');
check(env.sab, 'SharedArrayBuffer is available (pthreads)');
check(env.gl2, 'WebGL2 on the page');
check(env.ocgl2, 'WebGL2 on an OffscreenCanvas (the engine renders from a worker)');

console.log('\n2. boot into a running skirmish');
const t0 = Date.now();
while (frames.length < 30 && Date.now() - t0 < BOOT_MS && !fatal.length) await sleep(2000);
check(frames.length >= 30, `the simulation started (${frames.length} logic.frame records in ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
if (frames.length >= 30) {
  const a = frames.at(-1);
  await sleep(5000);
  const rate = (frames.at(-1) - a) / 5;
  check(rate > 15, `it keeps running (~${rate.toFixed(1)} logic frames/s; 30 is full speed)`);
}

console.log('\n3. it draws');
// Polled, not one shot: a skirmish opens on a fade from black, and the first sample can land in
// it (seen: stddev 1.1 at 19 s, the same build drawing the base at 20 s in another run). A
// Firefox screenshot can take several seconds, so 30 s gave as few as 3 samples, and runs on both
// the v0.3.2 and the R7 engine drew only at the 3rd sample (2026-12-13: 1 fail in 10 under a
// full CI_HEAVY run). The gate is "it draws at all", so allow 60 s.
const lumaOf = (b64) => page.evaluate(async (b64) => {
  const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
  const c = document.createElement('canvas'); c.width = 160; c.height = 100;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0, 160, 100);
  const d = g.getImageData(0, 0, 160, 100).data;
  let n = 0, s = 0, s2 = 0;
  for (let i = 0; i < d.length; i += 4) { const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; n++; s += y; s2 += y * y; }
  return Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2));
}, b64);
let luma = 0;
const lumas = [];
for (const end = Date.now() + 60000; luma <= 20 && Date.now() < end && !fatal.length; ) {
  const png = await page.screenshot({ path: SHOT });
  luma = await lumaOf(png.toString('base64'));
  lumas.push(luma.toFixed(1));
  if (luma <= 20) await sleep(3000);
}
console.log(`    luma stddev samples: ${lumas.join(' ')}`);
check(luma > 20, `the frame is not blank (luma stddev ${luma.toFixed(1)}; screenshot ${SHOT})`);

console.log('\n4. nothing fatal');
check(fatal.length === 0, `no aborts / page errors${fatal.length ? ': ' + fatal.slice(0, 5).join(' | ') : ''}`);

await browser.close();
if (failures.length) { console.error(`\nFAIL: firefox-smoke -- ${failures.length} check(s) failed`); process.exit(1); }
console.log('\nPASS: firefox-smoke -- the game boots and runs a skirmish in Firefox');
process.exit(0);
