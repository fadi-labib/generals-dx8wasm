// SPDX-License-Identifier: GPL-3.0-or-later
// The gameplay-dataset KILL SWITCH: a site built WITHOUT DATASET_RELAY_URL contains none of the
// feature -- no notice or data row, no dataset scripts, no window.gxDataset -- and a page of it sends nothing
// when a match ends. Three levels:
//   1. the page template (web/game-html.mjs), always;
//   2. the real static build (scripts/build-static.mjs into temp dirs, with and without the
//      variable), when an engine build exists (GX_BUILD_DIR, default build/wasm-engine-release);
//      skipped with a notice on a checkout without one (the hosted CI runner);
//   3. the page in headless Chromium: a finished match + every dataset entry point, with a relay
//      listening that must see 0 requests and browser interception that must see 0 foreign ones.
// Sabotage: the same harness against a dataset build (on by default) DOES see the upload, so the
// zero is not an artefact of the harness. dataset-e2e-test.mjs repeats level 3 with the real engine.
// Usage: node web-runtime/dataset-killswitch-test.mjs
import { createServer } from 'node:http';
import { readFileSync, existsSync, readdirSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { gameHtml } from '../web/game-html.mjs';
import { startLocalRelay } from '../relay/local-relay.mjs';
import { synthReplay, MP_OPTIONS } from './dataset/synth-replay.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let checks = 0; const failures = [];
const check = (ok, msg, extra) => { checks++; console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`); if (!ok) failures.push(msg); return ok; };
const build = { game: '68bd801', engine: 'f44cb21', sdk: '1a2b3c4', date: '2026-12-13' };
const base = { arguments: [], mpPrefix: 'mp/', localBroker: false, coiServiceWorker: true, build };

console.log('1. page template');
const off = gameHtml(base);
const offByo = gameHtml({ ...base, byoAssets: true });
for (const [name, h] of [['bundled', off], ['BYO', offByo]]) {
  check(!/dataset|gxDataset|__gxDatasetCfg|gxdatasetrow|ceiling/i.test(h), `${name} page without a relay URL mentions nothing of the dataset`);
  const withCeiling = gameHtml({ ...base, datasetCeiling: { streams: { errors: { mode: 'off', sample: 1 } } } });
  check(!/ceiling|dataset-switches/i.test(withCeiling), 'a ceiling without a relay URL is ignored: no ceiling, no dataset-switches.js');
}
const on = gameHtml({ ...base, datasetRelayUrl: 'https://relay.example' });
check(/<div class=gxrow id=gxdatasetrow><\/div>/.test(on) && /<script src="dataset\.js"><\/script>/.test(on), 'sabotage: with a relay URL the same check DOES find the toggle row and script');
check(on.indexOf('src="user-data.js"') < on.indexOf('src="dataset.js"') && on.indexOf('src="dataset.js"') < on.indexOf('assets.js'),
  'dataset.js loads after user-data.js (it wraps gxFlushUserData) and before the engine');
let threw = 0;
for (const bad of ['http://relay.example', 'javascript:alert(1)', 'https://x/"><script>', 'ftp://x']) { try { gameHtml({ ...base, datasetRelayUrl: bad }); } catch { threw++; } }
check(threw === 4, 'non-https relay URLs (and markup) are refused at build time');

console.log('2. static build');
const BUILD_DIR = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
if (!existsSync(join(repo, BUILD_DIR, 'GeneralsMD', 'GeneralsXZH.js'))) {
  console.log(`  SKIP  no engine build at ${BUILD_DIR} (set GX_BUILD_DIR); the template checks above still ran`);
} else {
  const tmp = mkdtempSync(join(tmpdir(), 'gx-killswitch-'));
  const run = (dir, extra) => spawnSync('node', ['scripts/build-static.mjs'], { cwd: repo, encoding: 'utf8',
    env: { ...process.env, GX_BUILD_DIR: BUILD_DIR, BYO: '1', DIST_DIR: join(tmp, dir), DATASET_RELAY_URL: '', ...extra } });
  const a = run('off', {}), b = run('on', { DATASET_RELAY_URL: 'https://relay.example' });
  check(a.status === 0 && b.status === 0, 'both builds succeed', (a.stderr + b.stderr).slice(-400));
  const filesOff = readdirSync(join(tmp, 'off', 'GeneralsMD')), filesOn = readdirSync(join(tmp, 'on', 'GeneralsMD'));
  check(!filesOff.some((f) => /dataset/.test(f)), 'build without DATASET_RELAY_URL ships no dataset*.js', filesOff.join(' '));
  check(filesOn.includes('dataset.js') && filesOn.includes('dataset-replay.js') && filesOn.includes('dataset-switches.js'), 'sabotage: the build WITH it ships all three scripts');
  check(!filesOff.includes('dataset-switches.js') && !/ceiling/.test(readFileSync(join(tmp, 'off', 'GeneralsMD', 'index.html'), 'utf8')), 'build without DATASET_RELAY_URL has no dataset-switches.js and no ceiling');
  const onHtml = readFileSync(join(tmp, 'on', 'GeneralsMD', 'index.html'), 'utf8');
  check(/"ceiling":\{"streams"/.test(onHtml), 'sabotage: the build WITH it carries the ceiling');
  const badStreams = run('badstreams', { DATASET_RELAY_URL: 'https://relay.example', DATASET_STREAMS: 'errors=maybe' });
  const badName = run('badname', { DATASET_RELAY_URL: 'https://relay.example', DATASET_STREAMS: 'bogus=on' });
  check(badStreams.status === 1 && badName.status === 1, 'an unknown DATASET_STREAMS value or name fails the build');
  const tuned = run('tuned', { DATASET_RELAY_URL: 'https://relay.example', DATASET_STREAMS: 'replays=optin,result=on:0.5' });
  const tunedHtml = tuned.status === 0 ? readFileSync(join(tmp, 'tuned', 'GeneralsMD', 'index.html'), 'utf8') : '';
  check(/"replays":\{"mode":"optin","sample":1\}/.test(tunedHtml) && /"result":\{"mode":"on","sample":0\.5\}/.test(tunedHtml), 'DATASET_STREAMS sets mode and sample in the baked ceiling', tuned.stderr.slice(-300));
  const textOff = filesOff.filter((f) => /\.(js|html|webmanifest)$/.test(f) && f !== 'GeneralsXZH.js').map((f) => readFileSync(join(tmp, 'off', 'GeneralsMD', f), 'utf8')).join('\n');
  // The two allowed mentions: problem-report.js's guarded hand-overs of a dead-input snapshot
  // (docs/TELEMETRY.md "Dead-input snapshot") and of a recorded error, both inert when the page has
  // no dataset object. Exactly those statements are removed before the check; any other reference
  // still fails it.
  const HANDOVERS = ["if (window.gxDataset && typeof window.gxDataset.snapshot === 'function') window.gxDataset.snapshot(snap);",
    "if (window.gxDataset && typeof window.gxDataset.error === 'function') window.gxDataset.error({ kind: kind, msg: msg, loc: loc, stack: stack });"];
  const strip = (t) => HANDOVERS.reduce((a, h) => a.split(h).join(''), t);
  check(HANDOVERS.every((h) => textOff.split(h).length === 2), 'the build carries exactly one guarded snapshot hand-over and one guarded error hand-over (problem-report.js)');
  const textOffBare = strip(textOff);
  check(!/gxDataset|__gxDatasetCfg|gxdatasetrow|gxdatanotice|\/v1\/(replay|snapshot|error|config)/.test(textOffBare), 'no page script of that build references the dataset or a relay endpoint (beyond those hand-overs)');
  check(/gxDataset/.test(strip(textOff + '\nwindow.gxDataset.error(e);')), 'sabotage: a second, unguarded reference survives the strip and would be caught');
  check(/not compiled in/.test(a.stdout) && /COMPILED IN/.test(b.stdout), 'the build log says which it is');
  const bad = run('bad', { DATASET_RELAY_URL: 'http://relay.example' });
  check(bad.status !== 0, 'a plain-http relay URL fails the build');
}

console.log('3. the page at runtime');
let html = '';
const server = createServer((q, s) => {
  const p = new URL(q.url, 'http://x').pathname;
  if (p === '/') { s.writeHead(200, { 'Content-Type': 'text/html' }).end(html); return; }
  const f = p.startsWith('/mp/') ? join(repo, 'web-mp', p.slice(4)) : join(repo, 'web', p.slice(1));
  if (/^\/(mp\/)?[a-z0-9-]+\.js$/.test(p) && existsSync(f) && p !== '/coi-serviceworker.js') { s.writeHead(200, { 'Content-Type': 'text/javascript' }).end(readFileSync(f)); return; }
  s.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const relay2 = await startLocalRelay({ origins: [ORIGIN] });

const browser = await chromium.launch({ headless: true });
async function scenario(pageHtml) {
  html = pageHtml;
  const ctx = await browser.newContext();
  const reqs = [];
  ctx.on('request', (r) => reqs.push(r.url()));
  const page = await ctx.newPage();
  const t0 = Date.now();
  await page.goto(ORIGIN + '/');
  const r = await page.evaluate(async ([old, b64]) => {
    const files = new Map();
    const dec = (x) => { const s = atob(x); const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; };
    window.Module.FS = {
      open(p) { if (!files.has(p)) throw new Error('ENOENT'); return { p }; },
      read(st, buf, off, len, pos) { const f = files.get(st.p); const n = Math.max(0, Math.min(len, f.length - pos)); buf.set(f.subarray(pos, pos + n), off); return n; },
      close() {}, readFile(p) { return files.get(p).slice(); },
    };
    window.gxUserDataState = 'ready';
    files.set('/gxuser/Replays/00000000.rep', dec(old));
    if (typeof window.gxFlushUserData === 'function') window.gxFlushUserData();
    files.set('/gxuser/Replays/00000000.rep', dec(b64));
    if (typeof window.gxFlushUserData === 'function') window.gxFlushUserData();
    let snap = 'absent';
    if (window.gxDataset) snap = window.gxDataset.snapshot({ verdict: 'x' });
    return { hasApi: typeof window.gxDataset !== 'undefined' && typeof window.gxMatchResult === 'function', noApi: typeof window.gxDataset === 'undefined' && typeof window.gxMatchResult === 'undefined', toggle: !!document.getElementById('gxdatasetrow') || !!document.getElementById('gxdatanotice'), snap,
      scripts: [...document.scripts].map((s) => s.src).filter((s) => /dataset/.test(s)).length };
  }, [synthReplay({ startTime: 1765600000 }).toString('base64'), synthReplay({ startTime: 1765600100, options: MP_OPTIONS }).toString('base64')]);
  await sleep(2500);
  const foreign = reqs.filter((u) => !u.startsWith(ORIGIN + '/'));
  const relayed = relay2.log.filter((e) => e.at >= t0);
  await ctx.close();
  return { ...r, foreign, relayed };
}
const r0 = await scenario(gameHtml({ ...base, coiServiceWorker: false }));
check(r0.noApi && !r0.toggle && r0.scripts === 0, 'no window.gxDataset, no window.gxMatchResult, no toggle, no dataset script in the page', JSON.stringify(r0));
check(r0.foreign.length === 0, 'a finished match sends nothing: 0 requests to any other origin (interception)', JSON.stringify(r0.foreign));
check(r0.relayed.length === 0, '...and the listening relay saw 0 requests', JSON.stringify(r0.relayed));
const r1 = await scenario(gameHtml({ ...base, coiServiceWorker: false, datasetRelayUrl: relay2.url }));
check(r1.hasApi && r1.toggle && r1.snap === true, 'sabotage: the same harness on a dataset build (collection on by default) finds the API, notice and About row', JSON.stringify({ ...r1, foreign: r1.foreign.length }));
check(r1.foreign.length >= 2 && r1.relayed.some((e) => e.path === '/v1/replay' && e.status === 201), 'sabotage: ...and DOES see the upload (both witnesses), so the zero above is real',
  JSON.stringify(r1.relayed));

await browser.close(); await relay2.close(); server.close();
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: dataset kill switch -- ${checks - failures.length}/${checks} checks passed`);
process.exit(failures.length ? 1 : 0);
