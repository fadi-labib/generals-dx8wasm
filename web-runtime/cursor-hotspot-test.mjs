// SPDX-License-Identifier: GPL-3.0-or-later
// Cursor hotspots reach SDL on wasm — the "cursor points ~15px off" defect (found live by the
// user on generals.fadilabib.com, 2026-08-27).
//
// The chain under test: gx_decode_cur_frame (SDL3Mouse.cpp) must read the .cur ICONDIRENTRY
// hotspot fields and publish them as SDL surface properties; loadCursorFromFile reads those
// properties (default 0!) into SDL_CreateAnimatedCursor. Before the fix the decoder dropped
// them, so EVERY cursor was anchored at its top-left pixel instead of its declared hotspot —
// 50 of the 52 shipped .ani files declare a non-zero hotspot (byte-parsed independently; most
// are (15,15), the art's center).
//
// Oracle: the engine emits cursor.hotspot_nonzero / cursor.hotspot_zero telemetry counters
// once, after initCursorResources — batched into two records, not per-cursor, so the boot
// burst cannot flood the 1024-slot ring (the OPFS counter lesson). Decision rule, fixed
// BEFORE the first run against the fixed engine:
//   - cursor.hotspot_nonzero >= 40  (44 cursors decode at boot; even if both zero-hotspot
//     files are among them, >= 42 must be non-zero — 40 leaves slack for art changes)
//   - cursor.hotspot_zero, if present, <= 2  (only 2 shipped files declare (0,0))
// A broken decoder cannot fake this: dropping hotspots puts every cursor in hotspot_zero.
// Values, not schedules: counters are polled to a deadline because telemetry batches.
//
// Needs the Debug engine + packed assets in build/wasm-engine (boot to cursor init only,
// SwiftShader is fine). Self-serves; nothing must be running on the port.
//
// Usage: node web-runtime/cursor-hotspot-test.mjs        (PORT=8186 default)
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8186);
const BOOT_DEADLINE_MS = Number(process.env.BOOT_MS || 240000);

const failures = [];
const check = (ok, msg, extra) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`);
  if (!ok) failures.push(msg);
};

// Serve the Debug tree ourselves. Poll OUR child for liveness before trusting the port —
// a stale listener from a previous run answers readiness instantly (the squatter trap).
const srv = spawn('node', [join(repo, 'scripts', 'serve-game.mjs')], {
  env: { ...process.env, PORT: String(PORT), GX_BUILD_DIR: 'build/wasm-engine' },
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
if (!ready) {
  console.log(`FAIL: game server never became ready on :${PORT} ${srvDied}`);
  srv.kill(); process.exit(1);
}

const gpuFlags = process.env.CAPGPU
  ? ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu']
  : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const browser = await chromium.launch({ headless: true, args: gpuFlags });
const page = await browser.newPage();

// Sum counter deltas by name from the [gxotel] console stream.
const counters = new Map();
let sawAnyTelemetry = false;
page.on('console', (msg) => {
  const t = msg.text();
  if (!t.startsWith('[gxotel] ')) return;
  sawAnyTelemetry = true;
  try {
    const r = JSON.parse(t.slice(9));
    if (r.k === 'counter') counters.set(r.n, (counters.get(r.n) || 0) + r.v);
  } catch {}
});

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });

// Poll to a deadline: the value is late (1 Hz pump, slow Debug boot), never wrong.
const t0 = Date.now();
while (Date.now() - t0 < BOOT_DEADLINE_MS) {
  if (counters.has('cursor.hotspot_nonzero')) break;
  await page.waitForTimeout(2000);
}

const nz = counters.get('cursor.hotspot_nonzero') || 0;
const z = counters.get('cursor.hotspot_zero') || 0;
console.log(`  observed after ${((Date.now() - t0) / 1000).toFixed(0)}s: ` +
  `hotspot_nonzero=${nz} hotspot_zero=${z} (telemetry seen: ${sawAnyTelemetry})`);

// If this fails with nonzero=0 AND zero=0 AND telemetry flowing, the engine predates the
// counters — rebuild build/wasm-engine (target z_generals). If zero is large and nonzero
// small, the decoder is dropping hotspots again: that is the defect this gate exists for.
check(sawAnyTelemetry, 'telemetry reached the page at all (else nothing below means anything)');
check(nz >= 40, `cursor.hotspot_nonzero >= 40 (real hotspots reached SDL)`, String(nz));
check(z <= 2, `cursor.hotspot_zero <= 2 (only 2 shipped cursors declare (0,0))`, String(z));

await browser.close();
srv.kill();
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: cursor hotspots — ${failures.length} failing check(s)`);
process.exit(failures.length ? 1 : 0);
