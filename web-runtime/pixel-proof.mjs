// SPDX-License-Identifier: GPL-3.0-or-later
// Deterministic in-game pixel comparison — the thing this project did not have when a rendering
// change landed (GT-09/GT-10).
//
// THE PROBLEM IT SOLVES. Every menu screen sits over the animated 3D shell map, whose camera pans
// continuously, so two captures never share a camera. A matched before/after attempt on 2026-08-07
// differed in **86% of pixels** — entirely from the camera, with both frames correct. A pixel diff
// of an animated scene carries no information in either direction: large does not mean broken and
// small does not mean fine.
//
// THE FIX. Boot with `-noshellmap`, which disables the animated backdrop and leaves a static menu.
// Two runs of the same build then differ in **297 of 912640 pixels (0.03%)**, confined to
// x[9..91] y[1..10] — the FPS counter and the wall-clock timestamp, which are *supposed* to differ.
// Masking that strip makes the comparison exact.
//
// THE ORACLE GUARD, which matters more than the diff. A static menu could easily stop exercising the
// code under test, and then a green comparison would mean nothing — this project's characteristic
// failure is a test that passes without touching the thing it names. So the run's telemetry is
// checked too: with `-noshellmap` the capture measured **49.4 buffer uploads per frame with
// gl.buf_whole_locks == 0**, i.e. every single upload took the partial-range path. If a future
// change makes the scene stop driving that path, this fails loudly instead of passing vacuously.
//
// USAGE
//   node web-runtime/pixel-proof.mjs <a.png> <b.png> [a.otel.ndjson]
//
// CAPTURE RECIPE (both sides must use -noshellmap and the same build dir):
//   GX_BUILD_DIR=build/wasm-engine-release PORT=8199 EXTRA='-noshellmap' node scripts/serve-game.mjs &
//   CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8199/ /tmp/shot.png 40000
import { readFileSync, existsSync } from 'node:fs';
import { chromium } from 'playwright';

// The HUD strip that legitimately differs between runs. Generous around the measured x[9..91]
// y[1..10] so a longer FPS string or a wider clock cannot leak past it.
const MASK = { x0: 0, y0: 0, x1: 220, y1: 24 };

const [aPath, bPath, otelPath] = process.argv.slice(2);
if (!aPath || !bPath) {
  console.error('usage: node pixel-proof.mjs <a.png> <b.png> [a.otel.ndjson]');
  process.exit(2);
}

let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures++;
};

// --- the oracle guard: was the code under test actually exercised? --------------------------
// Run FIRST. A pixel comparison over a scene that never drives the path is worse than no test,
// because it reports success.
if (otelPath && existsSync(otelPath)) {
  const g = {};
  for (const line of readFileSync(otelPath, 'utf8').split('\n')) {
    const m = line.match(/"n":"(gl\.buf_[a-z_]+)","v":([0-9.eE+-]+)/);
    if (m) (g[m[1]] ||= []).push(Number(m[2]));
  }
  const mean = (a) => (a && a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
  const uploads = mean(g['gl.buf_uploads']);
  const whole = mean(g['gl.buf_whole_locks']);
  console.log('coverage:');
  check(uploads > 10, 'the scene drives buffer uploads', `${uploads.toFixed(1)}/frame`);
  check(uploads > 0 && whole < uploads * 0.5,
    'most uploads take the PARTIAL-RANGE path (the code under test)',
    `whole-buffer locks ${whole.toFixed(1)}/frame`);
} else {
  check(false, 'telemetry supplied so coverage can be verified',
    'no .otel.ndjson passed — a green diff would not prove the path ran');
}

// --- the comparison -------------------------------------------------------------------------
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent('<canvas></canvas>');
const res = await page.evaluate(async ([a, b, mask]) => {
  const load = (src) => new Promise((r, j) => { const i = new Image(); i.onload = () => r(i); i.onerror = j; i.src = src; });
  const [i1, i2] = await Promise.all([load(a), load(b)]);
  if (i1.width !== i2.width || i1.height !== i2.height)
    return { err: `size ${i1.width}x${i1.height} vs ${i2.width}x${i2.height}` };
  const cv = document.createElement('canvas');
  cv.width = i1.width; cv.height = i1.height;
  const ctx = cv.getContext('2d');
  ctx.drawImage(i1, 0, 0); const d1 = ctx.getImageData(0, 0, cv.width, cv.height).data;
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.drawImage(i2, 0, 0); const d2 = ctx.getImageData(0, 0, cv.width, cv.height).data;
  let diff = 0, maxd = 0, masked = 0;
  let minx = 1e9, miny = 1e9, maxx = -1, maxy = -1;
  for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) {
    const i = (y * cv.width + x) * 4;
    const dd = Math.max(Math.abs(d1[i] - d2[i]), Math.abs(d1[i + 1] - d2[i + 1]), Math.abs(d1[i + 2] - d2[i + 2]));
    if (dd === 0) continue;
    if (x >= mask.x0 && x <= mask.x1 && y >= mask.y0 && y <= mask.y1) { masked++; continue; }
    diff++; if (dd > maxd) maxd = dd;
    if (x < minx) minx = x; if (x > maxx) maxx = x;
    if (y < miny) miny = y; if (y > maxy) maxy = y;
  }
  return { w: cv.width, h: cv.height, total: cv.width * cv.height, diff, masked, maxd,
           box: maxx < 0 ? null : [minx, miny, maxx, maxy] };
}, [
  'data:image/png;base64,' + readFileSync(aPath).toString('base64'),
  'data:image/png;base64,' + readFileSync(bPath).toString('base64'),
  MASK,
]);
await browser.close();

console.log('comparison:');
if (res.err) {
  check(false, 'images are the same size', res.err);
} else {
  console.log(`  (${res.w}x${res.h}, ${res.masked} differing pixels inside the HUD mask were ignored)`);
  check(res.diff === 0, 'the game renders identically outside the HUD',
    res.diff === 0 ? 'exact' : `${res.diff} px differ (${(100 * res.diff / res.total).toFixed(4)}%), ` +
      `max delta ${res.maxd}, bbox x[${res.box[0]}..${res.box[2]}] y[${res.box[1]}..${res.box[3]}]`);
}

console.log(failures ? `\nFAIL: pixel-proof — ${failures} failing check(s)` : '\nPASS: pixel-proof — 0 failing checks');
process.exit(failures ? 1 : 0);
