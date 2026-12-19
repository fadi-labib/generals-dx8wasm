// SPDX-License-Identifier: GPL-3.0-or-later
// web/platform-capture.js: the one-command live-tab capture behind docs/OPEN-ITEMS.md section 0d
// (one measured capture on Windows: ANGLE backend, build stamp, browser, frame cost) and the
// Android capture beside it.
//
// This matters more than it looks. The numbers a human posts from DevTools are only as honest as
// the snippet that assembled them, and the previous snippet in
// RESULTS-2026-08-07-frame-cost-and-platforms.md derived fps as 1000/frame.client -- the exact
// formula IM-15 showed overstates this port's rate roughly 3x. So the assertions below pin the
// traps, not the happy path: fps from client.frames, boot spans skipped, tel.dropped and
// span-absence both INVALID (never a vacuous pass), and the d3d verdict gated on validity.
//
// Fixtures are synthetic NDJSON with exactly known expected values, driven through the shipped
// file -- the same pattern gl-backend-test.mjs uses for web/gl-backend.js. No engine, no GPU.
//
// Usage: node web-runtime/platform-capture-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8197);
const src = readFileSync(join(repo, 'web', 'platform-capture.js'), 'utf8');

const failures = [];
const check = (ok, msg, extra) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`);
  if (!ok) failures.push(msg);
};
const approx = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1e-9;

check(src.startsWith('// SPDX-License-Identifier:'),
  'web/platform-capture.js carries an SPDX header');

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><body><div id=gxabout>Build <code>abc1234</code> · engine <code>def5678</code> · dx8wasm <code>0123abc</code> · 2026-12-13</div>` +
        `<script>${src}</script>`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);
check(await page.evaluate(() => typeof window.gxPlatformCapture === 'function'),
  'gxPlatformCapture is defined by the shipped file');

// Fixture A builders, inside the page so summarize() runs the real shipped code.
const A = await page.evaluate(() => {
  let seq = 0;
  const lines = [];
  const push = (r) => lines.push(JSON.stringify({ seq: ++seq, ...r }));
  for (let i = 0; i < 200; i++) push({ k: 'span', n: 'frame.client', ms: 100 });   // boot spikes
  for (let i = 0; i < 300; i++) push({ k: 'span', n: 'frame.client', ms: 2 });     // steady
  for (let i = 0; i < 50; i++) push({ k: 'span', n: 'frame.logic', ms: 1 });
  for (let i = 0; i < 10; i++) push({ k: 'gauge', n: 'client.frames', v: 10 });    // stale fps
  for (let i = 0; i < 10; i++) push({ k: 'gauge', n: 'client.frames', v: 60 });    // current fps
  for (let i = 0; i < 5; i++) push({ k: 'gauge', n: 'gl.buf_upload_ms', v: 0.4 });
  for (let i = 0; i < 5; i++) push({ k: 'gauge', n: 'gl.buf_waste_ratio', v: 1 });
  for (let i = 0; i < 5; i++) push({ k: 'gauge', n: 'gl.buf_uploads', v: 50 });
  for (let i = 0; i < 5; i++) push({ k: 'gauge', n: 'gl.draws', v: 2000 });
  lines.push('not json at all', '{"truncated"');
  return { lines, summary: window.GXPlatformCapture.summarize(lines) };
});
const sA = A.summary;
check(sA.valid === true, 'fixture A is a valid capture', JSON.stringify(sA.invalidReasons));
check(sA.malformed === 2, 'malformed lines are counted, not fatal', String(sA.malformed));
check(sA.frameClient.total === 500 && sA.frameClient.steadyCount === 300,
  'the 200 boot spans are skipped (500 total, 300 steady)',
  `${sA.frameClient.total}/${sA.frameClient.steadyCount}`);
check(approx(sA.frameClient.stats.mean, 2) && approx(sA.frameClient.stats.median, 2),
  'steady frame.client mean/median are 2 ms (boot spikes excluded)',
  `mean=${sA.frameClient.stats?.mean}`);
check(sA.fps && sA.fps.median === 60 && sA.fps.last === 60 && sA.fps.count === 10,
  'fps is the median of the LAST client.frames samples (60), not 1000/frame.client (500)',
  JSON.stringify(sA.fps));
check(sA.telDropped === 0, 'fixture A dropped nothing');
check(approx(sA.gl['gl.buf_upload_ms'], 0.4) && approx(sA.gl['gl.buf_waste_ratio'], 1) &&
      approx(sA.gl['gl.buf_uploads'], 50) && approx(sA.gl['gl.draws'], 2000),
  'gl gauges are averaged over their last samples', JSON.stringify(sA.gl));
check(approx(sA.frameLogic.mean, 1) && sA.frameLogic.count === 50,
  'frame.logic is summarized alongside', JSON.stringify(sA.frameLogic));

// Validity gates: both failure modes must refuse, loudly (GT-12 / TELEMETRY.md drop rule).
const dropped = await page.evaluate((lines) =>
  window.GXPlatformCapture.summarize([...lines, JSON.stringify({ seq: 99999, k: 'counter', n: 'tel.dropped', v: 3 })]), A.lines);
check(dropped.valid === false && /tel\.dropped=3/.test(dropped.invalidReasons.join('; ')),
  'tel.dropped > 0 invalidates the capture', JSON.stringify(dropped.invalidReasons));

const empty = await page.evaluate(() => window.GXPlatformCapture.summarize([]));
check(empty.valid === false && /no frame\.client spans/.test(empty.invalidReasons.join('; ')),
  'an empty capture is INVALID, not a vacuous pass (mean of nothing)', JSON.stringify(empty.invalidReasons));

// The verdict: d3d only counts as predicted when valid AND healthy; everything else says so.
const verdicts = await page.evaluate((good) => {
  const G = window.GXPlatformCapture;
  return {
    d3d: G.assess(good, { backend: 'd3d', vendor: 'nvidia', slow: false, software: false }),
    gl: G.assess(good, { backend: 'opengl', vendor: 'nvidia', slow: true, software: false }),
    none: G.assess(good, null),
  };
}, sA);
check(/prediction holds/.test(verdicts.d3d), 'd3d + valid + healthy => prediction holds', verdicts.d3d);
check(/not as predicted: ANGLE reports "opengl"/.test(verdicts.gl),
  'opengl on this capture would be "not as predicted", in those words', verdicts.gl);
check(/cannot be judged/.test(verdicts.none), 'missing __gxGL cannot be judged, not guessed', verdicts.none);
const invalidVerdict = await page.evaluate((bad) =>
  window.GXPlatformCapture.assess(bad, { backend: 'd3d' }), dropped);
check(/^INVALID/.test(invalidVerdict), 'an invalid capture refuses a verdict even on d3d', invalidVerdict);

// End to end in whole-buffer mode ({seconds: 0}): build stamp from the About DOM fixture,
// backend from __gxGL, formatted text paste-ready for an issue comment.
const e2e = await page.evaluate(async (lines) => {
  window.__gxGL = { backend: 'd3d', vendor: 'nvidia', slow: false, software: false,
                    renderer: 'ANGLE (NVIDIA GeForce RTX 4060 Direct3D11 vs_5_0 ps_5_0)' };
  window.gxTelemetryBuffer = lines.slice();
  const report = await window.gxPlatformCapture({ seconds: 0 });
  return { report, text: window.GXPlatformCapture.format(report) };
}, A.lines);
check(e2e.report.build && e2e.report.build.game === 'abc1234' &&
      e2e.report.build.engine === 'def5678' && e2e.report.build.sdk === '0123abc' &&
      e2e.report.build.date === '2026-12-13',
  'the build stamp is read from the About panel text', JSON.stringify(e2e.report.build));
check(e2e.report.gl.backend === 'd3d', 'the backend comes from window.__gxGL verbatim');
check(e2e.report.browser !== 'unknown browser' && !!e2e.report.userAgent,
  'browser label and UA are reported', `${e2e.report.browser} / ${e2e.report.userAgent}`);
for (const needle of ['ANGLE (NVIDIA GeForce RTX 4060 Direct3D11', 'backend: d3d', 'abc1234',
                      'tel.dropped: 0', 'fps: 60', 'prediction holds', 'mean 2.00 ms']) {
  check(e2e.text.includes(needle), `the formatted report contains "${needle}"`);
}
check(!/fps: 500/.test(e2e.text), 'the formatted report never publishes 1000/frame.client as fps');
check(/^[\x20-\x7E\n]*$/.test(e2e.text),
  'the formatted report is plain ASCII (safe to paste into a GitHub comment)');

// Live forward window: records before the mark must not pollute the sample. This is the user
// path on Windows ("play a bit, then run it"), so it is tested as a real async window, not
// only as summarize().
const live = await page.evaluate(async () => {
  let seq = 0;
  const buf = [];
  window.gxTelemetryBuffer = buf;
  for (let i = 0; i < 10; i++) buf.push(JSON.stringify({ seq: ++seq, k: 'span', n: 'frame.client', ms: 100 }));
  const pending = window.gxPlatformCapture({ seconds: 1 });
  await new Promise(r => setTimeout(r, 150));
  for (let i = 0; i < 120; i++) buf.push(JSON.stringify({ seq: ++seq, k: 'span', n: 'frame.client', ms: 3 }));
  for (let i = 0; i < 3; i++) buf.push(JSON.stringify({ seq: ++seq, k: 'gauge', n: 'client.frames', v: 60 }));
  const report = await pending;
  return { steady: report.summary.frameClient.steadyCount, mean: report.summary.frameClient.stats?.mean,
           fps: report.summary.fps?.median, boot: report.summary.frameClient.bootSkipped };
});
check(live.steady === 120 && approx(live.mean, 3) && live.boot === 0,
  'the live window contains only post-mark spans (120 x 3 ms; pre-mark 100 ms spans excluded)',
  JSON.stringify(live));
check(live.fps === 60, 'the live window reads fps from client.frames', JSON.stringify(live));

// --- wiring: the GT-03 trap -----------------------------------------------------------------
// A new web/ script must be (1) tagged in the page, (2) allowlisted by the dev server, and
// (3) copied by the static build. Textual checks are crude, but this exact failure is a silent
// 404 in one build only -- invisible to every behavioural gate above (game-keys-test pattern).
const { gameHtml } = await import(join(repo, 'web', 'game-html.mjs'));
for (const byoAssets of [false, true]) {
  const html = gameHtml({ byoAssets });
  check(html.includes('platform-capture.js'),
    `the ${byoAssets ? 'BYO' : 'bundled'} page loads platform-capture.js`);
  check(html.indexOf('telemetry.js') < html.indexOf('gl-backend.js') &&
        html.indexOf('gl-backend.js') < html.indexOf('platform-capture.js'),
    `the ${byoAssets ? 'BYO' : 'bundled'} page loads it after telemetry and gl-backend`);
}
check(readFileSync(join(repo, 'scripts', 'serve-game.mjs'), 'utf8').includes('/platform-capture.js'),
  'serve-game.mjs allowlists /platform-capture.js (GT-03)');
check(readFileSync(join(repo, 'scripts', 'build-static.mjs'), 'utf8').includes('platform-capture.js'),
  'build-static.mjs copies platform-capture.js into dist/ (GT-03)');

await page.close();
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: platform capture — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
