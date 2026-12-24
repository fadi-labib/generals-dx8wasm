// SPDX-License-Identifier: GPL-3.0-or-later
// Headless capture of the GeneralsX wasm engine. Spawns the engine's serve-game.mjs,
// loads it in headless Chromium (SwiftShader), waits, screenshots the canvas, and writes the
// console + telemetry beside the screenshot.
//
// ⚠️ GX_BUILD_DIR IS USUALLY REQUIRED. serve-game.mjs defaults to build/wasm-engine (Debug) while
// the tree you almost certainly want is build/wasm-engine-release. This file used to claim
// `node scratch-capture.mjs` worked bare; it did not, and because nothing had ever run it that
// stayed wrong (HP-10). The preflight below now says so instead of letting the failure surface
// 30 seconds later as ERR_CONNECTION_REFUSED from a browser talking to a server that had already
// exited -- an error naming the wrong thing entirely (the HP-01 shape).
//
//   GX_BUILD_DIR=build/wasm-engine-release node scratch-capture.mjs                    (menu)
//   GX_BUILD_DIR=build/wasm-engine-release MAP='Maps\\Armored Fury.map' WAIT=60000 \
//     OUT=/tmp/shot.png node scratch-capture.mjs
//
// OUTPUTS, all derived from OUT so parallel runs cannot overwrite each other (HP-11):
//   <OUT>                 the screenshot
//   <OUT>.log             EVERY console line, not a filtered tail
//   <OUT>.otel.ndjson     just the [gxotel] telemetry, one record per line
// The telemetry split matches scripts/cap-shot.mjs. Before it existed, analysis was run against
// stdout -- which carries only the last 40 *interesting* lines -- and silently saw 3 telemetry
// windows out of 65, which looks exactly like "the engine only emitted three times".
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Repo root, resolved from this file -- never a hardcoded absolute path.
// See docs/archive/RESULTS-2026-08-06-hardcoded-paths.md.
const ENG = process.env.ENG || join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8123);
const WAIT = Number(process.env.WAIT || 45000);
const OUT = process.env.OUT || '/tmp/gx-shot.png';
const BASE = OUT.replace(/\.png$/, '');

// --- preflight: fail here, naming the variable, rather than in the browser 30s later ----------
const buildDir = process.env.GX_BUILD_DIR || join('build', 'wasm-engine');
if (!existsSync(join(ENG, buildDir, 'GeneralsMD', 'GeneralsXZH.js'))) {
  const trees = existsSync(join(ENG, 'build'))
    ? readdirSync(join(ENG, 'build')).filter(d => existsSync(join(ENG, 'build', d, 'GeneralsMD', 'GeneralsXZH.js')))
    : [];
  console.error(`FAIL: no engine build at ${buildDir}/GeneralsMD/GeneralsXZH.js`);
  console.error(trees.length
    ? `  built trees that DO exist: ${trees.map(d => `build/${d}`).join(', ')}\n` +
      `  re-run with:  GX_BUILD_DIR=build/${trees[0]} node web-runtime/scratch-capture.mjs`
    : '  no built engine at all. Run:  BUILD_TYPE=Release bash scripts/build-engine.sh z_generals');
  process.exit(1);
}

const srv = spawn('node', ['scripts/serve-game.mjs'], {
  cwd: ENG, env: { ...process.env, PORT: String(PORT) }, stdio: 'inherit',
});
const done = () => { try { srv.kill('SIGKILL'); } catch {} };
process.on('exit', done);

// Poll for readiness instead of sleeping a guessed interval -- a fixed sleep is either flaky or
// slow. The CHILD IS CHECKED FIRST on every iteration, before the fetch: if something else already
// holds the port our server dies with EADDRINUSE while the fetch happily talks to the squatter, so
// a fetch success alone does not prove our process answered. Same reasoning as scripts/ci.sh's
// serve_on().
//
// THE 200ms BELOW IS LOAD-BEARING, and this file shipped without it for one revision. node needs a
// moment (~80ms here) to attempt the bind and exit; without the delay the very first iteration sees
// a child that is still alive AND a squatter answering instantly, declares success, and the run
// dies 45 seconds later inside Playwright with "Target page, context or browser has been closed".
// Checking the PID first is necessary and not sufficient -- it has to be checked after the child
// has had the chance to fail. ci.sh documents this race; reproducing it here while quoting that
// comment is what proved the comment alone does not implement anything.
await new Promise(r => setTimeout(r, 200));
let up = false;
for (let i = 0; i < 60; i++) {
  if (srv.exitCode !== null) {
    console.error(`FAIL: serve-game.mjs exited (code ${srv.exitCode}) before binding :${PORT}.`);
    console.error('  Either the port is already in use, or the build check above passed but the');
    console.error('  server disagreed -- its output is inherited above this line.');
    process.exit(1);
  }
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(500) });
    if (r.ok) { up = true; break; }
  } catch { /* not up yet */ }
  await new Promise(r => setTimeout(r, 250));
}
if (!up) { console.error(`FAIL: game server never came up on :${PORT}`); process.exit(1); }

const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
let browser;
// The bare `catch {}` this loop used to have is HP-03 -- swallowing the error turns an
// environment-wide fault (no browser installed at all) into "could not launch Chromium" with no
// clue which of the three attempts failed or why. Keep the fallback chain, keep the reasons.
const launchErrors = [];
for (const opts of [{}, { channel: 'chrome' }, { executablePath: '/usr/bin/google-chrome' }]) {
  try { browser = await chromium.launch({ headless: true, args, ...opts }); break; }
  catch (e) { launchErrors.push(`${JSON.stringify(opts)}: ${String(e.message).split('\n')[0]}`); }
}
if (!browser) {
  console.error('FAIL: could not launch Chromium. Each attempt, with its reason:');
  for (const e of launchErrors) console.error(`  - ${e}`);
  console.error('  If none is installed:  (cd web-runtime && npx playwright install chromium)');
  done(); process.exit(1);
}
const VW = Number(process.env.VW || 1024), VH = Number(process.env.VH || 768);
const ctx = await browser.newContext({ viewport: { width: VW, height: VH } });
const page = await ctx.newPage();
const logs = [];
page.on('console', m => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`));

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 30000 });
console.log(`loaded; waiting ${WAIT}ms for engine boot + render...`);
await page.waitForTimeout(WAIT);

// Scroll the camera into the map interior. A -file skirmish has no player start, so
// the camera boots at the map corner (only edge/border cells visible). Arrow keys
// scroll the tactical camera. SCROLL='r30,d20' => 30 right presses then 20 down.
const SCROLL = process.env.SCROLL || '';
if (SCROLL) {
  await page.locator('canvas').first().click({ position: { x: 512, y: 384 } }).catch(() => {});
  for (const part of SCROLL.split(',')) {
    const key = { r: 'ArrowRight', l: 'ArrowLeft', u: 'ArrowUp', d: 'ArrowDown' }[part[0]];
    const n = Number(part.slice(1)) || 0;
    for (let i = 0; i < n && key; i++) { await page.keyboard.press(key); await page.waitForTimeout(40); }
  }
  await page.waitForTimeout(2000);   // let terrain/shroud settle after the move
}
// RTS mouse edge-scroll. EDGE='r' | 'l' | 'u' | 'd' — park cursor at that screen
// edge and hold for EDGE_MS so the engine's edge-scroll pushes the camera inward.
const EDGE = process.env.EDGE || '';
if (EDGE) {
  const pt = { r: [1022, 384], l: [2, 384], u: [512, 2], d: [512, 766] }[EDGE] || [1022, 384];
  const ms = Number(process.env.EDGE_MS || 6000);
  await page.mouse.move(pt[0], pt[1]);
  for (let t = 0; t < ms; t += 200) { await page.mouse.move(pt[0], pt[1]); await page.waitForTimeout(200); }
  await page.mouse.move(512, 384);
  await page.waitForTimeout(1500);
}

await page.screenshot({ path: OUT });
console.log(`\n=== screenshot -> ${OUT} ===`);

// Everything, beside the screenshot. Paths derive from OUT so two runs cannot clobber each other,
// and so the files are findable without knowing that this script once wrote to a fixed /tmp path.
const logPath = `${BASE}.log`;
const otelPath = `${BASE}.otel.ndjson`;
const otel = logs.filter(l => l.includes('[gxotel] ')).map(l => l.slice(l.indexOf('[gxotel] ') + 9));
writeFileSync(logPath, logs.join('\n'));
writeFileSync(otelPath, otel.join('\n') + (otel.length ? '\n' : ''));

// The tail below is a CONVENIENCE, not the data. Say what it is withholding: analysis run against
// stdout once saw 3 telemetry windows out of 65 and read that as the engine emitting three times.
// Telemetry is EXCLUDED from this tail. The filter matches `gl`, and every gauge is named
// `gl.something`, so before the split below every [gxotel] record matched and the tail meant to
// surface rendering diagnostics (display mode, texture format, bit depth) was ~100% gauge spam --
// the diagnostics it exists for were pushed off the end. The telemetry has its own file now.
const interesting = logs.filter(l => !l.includes('[gxotel] ') &&
  /error|fail|gl|display|texture|bit.?depth|format|R5G6B5|16-bit|colou?r mode|resolution|width|height|BackBuffer|stencil|shadow/i.test(l));
const TAIL = Number(process.env.TAIL || 40);
console.log(`console lines: ${logs.length} total, ${otel.length} telemetry records`);
console.log(`  full console   -> ${logPath}`);
console.log(`  telemetry only -> ${otelPath}`);
console.log(`Interesting tail (last ${Math.min(TAIL, interesting.length)} of ${interesting.length} matching lines — ` +
            `NOT the full log; parse the files above, not this):`);
console.log(interesting.slice(-TAIL).join('\n'));

await browser.close();
done();
process.exit(0);
