// SPDX-License-Identifier: GPL-3.0-or-later
// What the engine does when the browser stops feeding it frames (the backgrounded-tab question).
//
// OPEN-ITEMS §1b carried two untested claims:
//   (a) no explicit sim/render pause is needed while hidden, "because requestAnimationFrame stops
//       when a tab hides, so the loop halts on its own" and the fixed-timestep accumulator is
//       clamped to one frame (GameEngine.cpp canUpdateRegularGameLogic) — no catch-up burst;
//   (b) `emscripten_proxy_async failed` aborts under rapid focus/tab churn, previously written off
//       as test-rig pressure, now more plausible because touch dispatches synthetic DOM events.
//
// **Claim (a) is about the wrong rAF, which phase 1 pins down.** `GameEngine::execute()` calls
// `emscripten_set_main_loop(wasm_engine_frame, 0, 1)` — rAF cadence — but under `PROXY_TO_PTHREAD`
// that runs on a WORKER. Measured: while the simulation advances at ~30 logic frames/s, the PAGE's
// `requestAnimationFrame` is called **0 times/s**, so nothing the page does to its own rAF affects
// the engine. The worker scope, however, *does* expose `requestAnimationFrame` (Chrome implements
// it in `DedicatedWorkerGlobalScope` for OffscreenCanvas), so Emscripten uses the real thing there
// rather than its `setTimeout` fallback — the loop keeps rAF semantics, one level down.
//
// That leaves claim (a) plausible but still unproven in the part that matters: whether a hidden
// tab stops its *workers'* rAF as well. That cannot be answered headlessly (trap 1 below), so it
// stays open and belongs to MANUAL-TESTS.md T4. If it turns out workers keep animating, a
// backgrounded tab keeps simulating — which for lockstep multiplayer is a materially different
// situation from halting, since every peer waits on the slowest.
//
// ⚠️ TWO TRAPS THAT MAKE THIS TEST LOOK EASIER THAN IT IS:
//   1. **Headless Chrome cannot hide a tab.** `bringToFront()` on a second page leaves the first at
//      `visibilityState: 'visible'` with rAF still firing ~60/s, and `Page.setWebLifecycleState`
//      `{state:'frozen'}` returns OK while changing nothing (measured: 121 rAF callbacks in the 2 s
//      after "freezing"). A harness that hid a tab that way and asserted "the engine paused" would
//      be asserting nothing.
//   2. **Withholding the PAGE's rAF does nothing** (see above), and an earlier draft of this file
//      did exactly that: it "passed" a no-catch-up-burst assertion measured across a stall that
//      never happened. The loop must be starved where it actually runs.
// So starvation here is CPU throttling via CDP, which applies to the renderer including its
// workers. It slows the loop instead of stopping it — which is what a hidden tab does anyway.
//
// Oracle: the `logic.frame` gauge's VALUES, never record arrival times (the telemetry channel is
// batched; three timing oracles have already lied here — docs/HARNESS-TRAPS.md §1).
//
// Usage: node web-runtime/lifecycle-test.mjs
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Repo root, resolved from this file -- never a hardcoded absolute path.
// See docs/archive/RESULTS-2026-08-06-hardcoded-paths.md.
const ENG = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8321);
const BUILD = process.env.GX_BUILD_DIR || 'build/shrunk-audio-only';
const BOOT_MS = Number(process.env.BOOT_MS || 180000);
const STARVE_MS = Number(process.env.STARVE_MS || 15000);
// 100x, not 50x: step 2 only proves the loop really was starved (rate < 75% of normal), which is
// what makes step 3's "no catch-up burst" mean anything. At 50x the engine starved to 18-19.5 frames/s
// of 30 (~62%); after the 2026-11 upstream merge made a frame cheaper, 50x left it at 23.3 (78%) and
// the premise failed while the real property (no payback) still held.
const THROTTLE = Number(process.env.THROTTLE || 100);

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

// Real GPU (ANGLE-GL): SwiftShader's ~5 FPS would make "did the counter move" a weak signal.
const browser = await chromium.launch({
  headless: true, executablePath: '/usr/bin/google-chrome',
  args: ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu',
    '--no-sandbox', '--disable-dev-shm-usage'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();

const frames = [];
const aborts = [];
page.on('console', (m) => {
  const t = m.text();
  if (t.startsWith('[gxotel] ')) {
    try { const r = JSON.parse(t.slice(9)); if (r.n === 'logic.frame') frames.push(r.v); } catch { /* partial */ }
  }
  if (/proxy_async|abort\(|Aborted|RuntimeError/i.test(t)) aborts.push(t);
});
page.on('pageerror', (e) => aborts.push('pageerror: ' + e.message));

// Count page-level rAF callbacks, to show the engine's frames do not come from here.
await page.addInitScript(() => {
  const real = window.requestAnimationFrame.bind(window);
  window.__rafCalls = 0;
  window.requestAnimationFrame = (cb) => real((t) => { window.__rafCalls++; cb(t); });
});

console.log(`booting a skirmish on http://127.0.0.1:${PORT}/ (${BUILD})`);
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 60000 });
const bootStart = Date.now();
while (frames.length < 30 && Date.now() - bootStart < BOOT_MS) await sleep(2000);
if (frames.length < 30) {
  console.error(`FAIL: engine never reached a running skirmish (${frames.length} logic.frame records)`);
  await browser.close(); process.exit(1);
}
console.log(`  booted: ${frames.length} logic.frame records, latest frame ${frames.at(-1)}`);

// ---- 1. what actually drives the loop ----
console.log('\n1. the loop rAF lives on the worker, not the page (§1b premise)');
const rafA = await page.evaluate(() => window.__rafCalls);
const fA = frames.at(-1);
await sleep(3000);
const rafRate = (await page.evaluate(() => window.__rafCalls) - rafA) / 3;
const simRate = (frames.at(-1) - fA) / 3;
check(simRate > 5, `the simulation is running (~${simRate.toFixed(0)} logic frames/s)`);
check(rafRate < 1, `the page's rAF is NOT driving it (~${rafRate.toFixed(1)} page rAF callbacks/s while simulating)`);

// Where the loop's rAF comes from, then. Note Playwright exposes only some of the pthread
// workers, so this reports the scope rather than claiming to have found the engine thread.
const workers = page.workers();
console.log(`    worker targets visible: ${workers.length}`);
let workerHasRaf = null;
for (const w of workers) {
  try {
    const info = await w.evaluate(() => ({
      scope: self.constructor.name,
      hasRaf: typeof globalThis.requestAnimationFrame === 'function',
    }));
    console.log(`    worker: scope=${info.scope} requestAnimationFrame=${info.hasRaf}`);
    if (workerHasRaf === null) workerHasRaf = info.hasRaf;
  } catch (e) { console.log(`    worker: not evaluable (${e.message.split('\n')[0]})`); }
}
if (workerHasRaf !== null) {
  // Documents the mechanism rather than gating on it: rAF present on the worker means Emscripten
  // uses the real rAF there, so the loop's cadence is a worker-side rAF one level below the page.
  check(workerHasRaf === true,
    'the worker scope exposes requestAnimationFrame — the loop keeps rAF cadence, on the worker');
} else {
  console.log('    (no worker was evaluable; the rAF-count assertion above already shows the page is not driving frames)');
}

// ---- 2. starve the loop where it actually runs ----
console.log(`\n2. starving the loop (CDP CPU throttle ${THROTTLE}x for ${STARVE_MS / 1000}s)`);
const cdp = await ctx.newCDPSession(page);
const fBefore = frames.at(-1);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
await sleep(STARVE_MS);
const fStarved = frames.at(-1);
const starvedRate = (fStarved - fBefore) / (STARVE_MS / 1000);
check(starvedRate < simRate * 0.75,
  `starvation slowed the simulation: ${starvedRate.toFixed(1)} frames/s vs ${simRate.toFixed(1)} unstarved`);

// ---- 3. the accumulator does not pay back the lost time ----
console.log('\n3. no catch-up burst when normal speed returns');
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
const OBSERVE_S = 4;
const marks = [];
for (let i = 0; i < OBSERVE_S; i++) { await sleep(1000); marks.push(frames.at(-1)); }
const advanced = marks.at(-1) - fStarved;
// A payback would replay the wall time lost while starved: at ~30 Hz logic, 15 s of starvation
// owes ~450 frames. Normal progress over the 4 s observation window is ~120.
const owed = (STARVE_MS / 1000) * simRate;
const normal = OBSERVE_S * simRate;
check(advanced > 0, `the simulation recovered (advanced ${advanced} frames in ${OBSERVE_S}s)`);
check(advanced < normal * 1.6,
  `no payback: advanced ${advanced}, normal would be ~${normal.toFixed(0)}, a full payback ~${(owed + normal).toFixed(0)}`);
console.log(`    per-second marks after recovery: ${marks.join(' ')}`);

// ---- 4. focus / event churn on the proxied path ----
console.log('\n4. focus and pointer churn does not abort the proxied event path');
const abortsBefore = aborts.length;
const fChurn = frames.at(-1);
for (let i = 0; i < 40; i++) {
  await page.evaluate(() => {
    // The DOM events a real focus change fires, plus the synthetic pointer traffic
    // touch-controls.js produces — these are what get proxied to the engine pthread.
    window.dispatchEvent(new Event('blur'));
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    const cv = document.getElementById('canvas');
    if (cv) {
      cv.dispatchEvent(new PointerEvent('pointerdown', { clientX: 640, clientY: 400, bubbles: true }));
      cv.dispatchEvent(new PointerEvent('pointerup', { clientX: 640, clientY: 400, bubbles: true }));
    }
  });
  await sleep(25);
}
await sleep(3000);
check(aborts.length === abortsBefore,
  `no abort or page error across 40 focus/visibility/pointer cycles (${aborts.length - abortsBefore} seen)`);
check(frames.at(-1) > fChurn, `still simulating after the churn (frame ${fChurn} -> ${frames.at(-1)})`);
if (aborts.length) console.log('    aborts seen:\n      ' + aborts.slice(0, 5).join('\n      '));

await browser.close();
srv.kill('SIGKILL');
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: lifecycle-test — ${failures.length} failure(s)`);
console.log('NOTE: a genuinely hidden tab is NOT reproducible headlessly (see header). What is');
console.log('      covered here is starvation and recovery; MANUAL-TESTS.md T4 is the real thing.');
if (failures.length) { failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
