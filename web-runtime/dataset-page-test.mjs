// SPDX-License-Identifier: GPL-3.0-or-later
// Anonymous field data, page side, without the engine: the REAL game page (web/game-html.mjs,
// built with a relay URL) in headless Chromium, talking to the REAL relay Worker run under Node
// (relay/local-relay.mjs). The engine's two touch points are simulated: Module.FS (a small fake
// holding /gxuser/Replays/00000000.rep, built in the engine's byte layout by synth-replay.mjs) and
// the engine's "replay closed" call to window.gxFlushUserData(). dataset-e2e-test.mjs does the
// same against the real engine on a GPU.
//
// What is proven, each by a value the relay stored or a request the browser made:
//   default  on: GET /v1/config at load; a finished match sends one replay whose `session` is a
//            32-hex tab ID that differs on every page load and is never in localStorage;
//            localStorage stays empty without interaction; the old gx-dataset-consent key is removed.
//   notice   shown with the exact text; Turn off -> nothing more is sent (match, error, snapshot),
//            queued uploads dropped, all four streams stored as off; after a reload: no notice,
//            still off. Works for the tab even when localStorage throws.
//   About    one checkbox per stream with the exact labels; unticking only replays keeps errors;
//            ticking an opt-in stream (build ceiling replays=optin) is what starts its uploads.
//   switches relay STREAM_CONFIG errors off -> no error request once the config arrived; relay
//            unreachable -> the ceiling is used and the error goes out when the relay is back;
//            403 and 429 'daily budget' stop that stream for the tab.
//   errors   envelope with tab ID, match ID and logic frame; room key scrubbed; a repeat within 1 s
//            folded into n; 30 distinct errors -> exactly 20 requests (maxPerTab).
//   replay   not the one already on disk at load, not one under minFrames; exactly one upload per
//            match; names -> P1..P8, addresses and beacon text gone, stored bytes = the anonymiser's
//            output; sidecar fields; no Referer, no cookies; a 503 is retried; match ID =
//            sha256(tab \n startTime), known from the moment the replay header appears.
//   snapshot stored (strings scrubbed), at most 3 per page load; pagehide sends what is queued
//            with keepalive.
// Plus sabotage: each oracle is shown to fail on a broken input.
// Usage: node web-runtime/dataset-page-test.mjs
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { chromium } from 'playwright';
import { gameHtml } from '../web/game-html.mjs';
import { startLocalRelay } from '../relay/local-relay.mjs';
import { synthReplay, MP_OPTIONS, MP_NAMES } from './dataset/synth-replay.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let checks = 0; const failures = [];
const check = (ok, msg, extra) => { checks++; console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`); if (!ok) failures.push(msg); return ok; };

const NOTICE = 'This site collects anonymous gameplay data (replays, match results, errors) to improve the game and train its AI. Nothing identifies you.';
const LABELS = { errors: 'Error reports (what broke, browser, build)', watchdog: 'Input watchdog snapshots',
  replays: 'Match replays (player names removed)', result: 'Match results and score stats' };
const ALL = ['errors', 'watchdog', 'replays', 'result'];

// ---- docs/PRIVACY.md says the same as the page: the four stream labels and the notice sentence ----
{
  const privacy = readFileSync(join(repo, 'docs', 'PRIVACY.md'), 'utf8').replace(/\s+/g, ' ');
  for (const n of ALL) check(privacy.includes(LABELS[n]), `docs/PRIVACY.md carries the "${n}" stream label`, LABELS[n]);
  check(privacy.includes(NOTICE.replace(/\s+/g, ' ')), 'docs/PRIVACY.md quotes the page notice text');
  const pageSrc = readFileSync(join(repo, 'web', 'dataset.js'), 'utf8');
  for (const n of ALL) check(pageSrc.includes(LABELS[n]), `web/dataset.js carries the "${n}" stream label`, LABELS[n]);
}

// ---- the page server: one game page per path, each a different build of the same files ----
const pages = {};
const server = createServer((q, s) => {
  const p = new URL(q.url, 'http://x').pathname;
  if (pages[p]) { s.writeHead(200, { 'Content-Type': 'text/html' }).end(pages[p]); return; }
  const f = p.startsWith('/mp/') ? join(repo, 'web-mp', p.slice(4)) : join(repo, 'web', p.slice(1));
  if (/^\/(mp\/)?[a-z0-9-]+\.js$/.test(p) && existsSync(f)) { s.writeHead(200, { 'Content-Type': 'text/javascript' }).end(readFileSync(f)); return; }
  s.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const relay = await startLocalRelay({ origins: [ORIGIN] });
const relayOff = await startLocalRelay({ origins: [ORIGIN], streamConfig: '{"errors":{"mode":"off"}}' });
const build = { game: '68bd801', engine: 'f44cb21', sdk: '1a2b3c4', date: '2026-12-13' };
const base = { arguments: [], mpPrefix: 'mp/', localBroker: false, coiServiceWorker: false, build };
pages['/'] = gameHtml({ ...base, datasetRelayUrl: relay.url });
// A build made with DATASET_STREAMS=replays=optin (build-static.mjs bakes exactly this ceiling).
pages['/optin.html'] = gameHtml({ ...base, datasetRelayUrl: relay.url, datasetCeiling: { streams: {
  errors: { mode: 'on', sample: 1 }, watchdog: { mode: 'on', sample: 1 }, replays: { mode: 'optin', sample: 1 }, result: { mode: 'on', sample: 1 } } } });
pages['/cfgoff.html'] = gameHtml({ ...base, datasetRelayUrl: relayOff.url });
const URLQ = '?room=ABCD-EFGH&hc=SECRT-CODE1';

// The page's own anonymiser, for the expected bytes.
const vctx = {}; vm.createContext(vctx); vm.runInContext(readFileSync(join(repo, 'web', 'dataset-replay.js'), 'utf8'), vctx);
const expectAnon = (buf) => Buffer.from(vctx.GXDatasetReplay.anonymise(new Uint8Array(buf)).bytes);
const matchIdOf = (tab, start) => createHash('sha256').update(tab + '\n' + start).digest('hex').slice(0, 32);

const browser = await chromium.launch({ headless: true });
const requests = [];
const foreign = (since = 0) => requests.filter((r) => r.at >= since && !r.url.startsWith(ORIGIN + '/') && !r.url.startsWith('data:') && !r.url.startsWith('blob:'));
const posts = (r, since = 0, path = null) => r.log.filter((e) => e.at >= since && e.method === 'POST' && (!path || e.path === path));

async function newCtx(init) {
  const ctx = await browser.newContext();
  ctx.on('request', (r) => requests.push({ url: r.url(), method: r.method(), at: Date.now() }));
  if (init) await ctx.addInitScript(init);
  return ctx;
}
// Fake engine FS + replay writer. A replay "finishes" when we write it with frames > 0 and call
// gxFlushUserData(), which is exactly what RecorderClass::stopRecording does.
async function installFS(page) {
  await page.evaluate(() => {
    const files = new Map();
    window.Module.FS = {
      open(p) { if (!files.has(p)) throw new Error('ENOENT'); return { p }; },
      read(st, buf, off, len, pos) { const f = files.get(st.p); const n = Math.max(0, Math.min(len, f.length - pos)); buf.set(f.subarray(pos, pos + n), off); return n; },
      close() {},
      readFile(p) { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p).slice(); },
    };
    window.__putReplay = (b64) => { const s = atob(b64); const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); files.set('/gxuser/Replays/00000000.rep', a); };
    window.gxUserDataState = 'ready';
  });
}
// Waits until the relay's config was applied (or failed). A reload may take it from the HTTP cache
// (the relay sends max-age=300), so the relay log is not the signal.
async function open(ctx, path = '/' + URLQ, before = null) {
  const page = await ctx.newPage();
  if (before) await before(page);
  page.on('console', (m) => { const t = m.text(); if (t.startsWith('[gxdataset]')) console.log('     page: ' + t); });
  await page.goto(ORIGIN + path);
  await installFS(page);
  await waitFor(async () => (await page.evaluate(() => window.gxDataset && window.gxDataset.state().remote)) !== 'pending', 5000, 'config applied');
  // This harness serves no engine files, so every page reports one error of its own at load
  // ("engine load failed"). Let it go out first, so it cannot race what a test does next.
  await waitFor(async () => { const s = await state(page); return s.stats.errors >= 1 || !s.streams.errors.active; }, 5000, 'the page\'s own load error');
  await sleep(1200);
  await waitFor(async () => (await state(page)).queued === 0, 5000, 'the load error delivered');
  return page;
}
const finishMatch = async (page, buf) => { await page.evaluate((b64) => { window.__putReplay(b64); window.gxFlushUserData(); }, buf.toString('base64')); };
// Baseline: a replay from an earlier session is on disk when the engine starts.
const baseline = (page) => finishMatch(page, synthReplay({ startTime: 1765600000 }));
const state = (page) => page.evaluate(() => window.gxDataset.state());
// A real uncaught error, thrown from a timer so it reaches window.onerror like a game script's would.
const throwError = (page, msg) => page.evaluate((m) => { setTimeout(() => { throw new Error(m); }, 0); }, msg);
const lsDump = (page) => page.evaluate(() => { const o = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); } return o; });
const choices = async (page) => JSON.parse((await page.evaluate(() => localStorage.getItem('gx-data-choices'))) || 'null');
async function waitFor(pred, ms, what) { const dl = Date.now() + ms; while (Date.now() < dl) { if (await pred()) return true; await sleep(100); } console.log(`     (timed out waiting for ${what})`); return false; }
const openAbout = async (page) => { if (await page.isHidden('#gxabout')) await page.click('#gxaboutbtn'); };
const r2Json = async (r, key) => JSON.parse(await (await r.r2.get(key)).text());
const errKeys = () => relay.r2.keys().filter((k) => k.startsWith('v1/errors/'));
// The page itself reports errors too (here: the engine files this harness does not serve), so the
// test's own error is found by its text.
async function findErr(re) { for (const k of errKeys()) { const j = await r2Json(relay, k); if (re.test(j.msg)) return [k, j]; } return [null, {}]; }
let seq = 1765600100;
const nextStart = () => (seq += 100);

console.log('part 1: a fresh browser, nothing touched');
const ctxA = await newCtx();
let page = await open(ctxA);
const api = await page.evaluate(() => ['snapshot', 'error', 'matchResult', 'state'].map((k) => typeof window.gxDataset[k]).join());
check(api === 'function,function,function,function', 'window.gxDataset has snapshot, error, matchResult, state', api);
check(relay.log.filter((e) => e.method === 'GET' && e.path === '/v1/config').length === 1, 'the page fetched GET /v1/config once at load');
const st0 = await state(page);
check(/^[0-9a-f]{32}$/.test(st0.tab) && !('on' in st0) && !('session' in st0), 'state(): a 32-hex tab ID, no on/session fields', JSON.stringify(st0));
check(ALL.every((k) => st0.streams[k].active && st0.streams[k].mode === 'on'), 'every stream is on and active by default', JSON.stringify(st0.streams));
check(st0.matchId === null, 'no match ID before a match starts');
await sleep(500);
check(JSON.stringify(await lsDump(page)) === '{}', 'localStorage is empty after a load with no interaction', JSON.stringify(await lsDump(page)));
check(await page.isVisible('#gxdatanotice'), 'the notice bar is shown');
check((await page.textContent('#gxdatanoticetext')) === NOTICE, 'the notice text is exact', await page.textContent('#gxdatanoticetext'));
check(await page.isVisible('#gxdataoff') && await page.isVisible('#gxdatadetails') && await page.isVisible('#gxdataclose'), 'the notice has Turn off, Details and a close button');
check(((await page.textContent('#gxdataoff')) || '').trim() === 'Turn off' && ((await page.textContent('#gxdatadetails')) || '').trim() === 'Details', 'button labels: Turn off, Details');
await page.click('#gxdatadetails');
check(await page.isVisible('#gxabout') && await page.isVisible('#gxdatasetrow'), 'Details opens the About panel at the data section');
check(!(await page.isVisible('#gxdatanotice')), 'Details closes the notice');
check((await choices(page))?.notice === 1, 'dismissing the notice is stored (notice: 1)', JSON.stringify(await choices(page)));
for (const k of ALL) {
  const lab = (await page.textContent(`label[for=gxdata-${k}]`).catch(() => null)) || '';
  check(lab.trim() === LABELS[k] && await page.isChecked(`#gxdata-${k}`), `About: "${LABELS[k]}" checkbox, ticked`, lab);
}
check(await page.isVisible('#gxdataalloff') && /Turn all off/.test(await page.textContent('#gxdataalloff')), 'About: a "Turn all off" button');
const rowText = await page.textContent('#gxdatasetrow');
check(/PRIVACY\.md/.test(await page.getAttribute('#gxdatasetrow a', 'href')) && !rowText.includes(st0.tab), 'About: a privacy link, and no ID shown', rowText.slice(0, 200));

await baseline(page);
// The replay header appears with frames 0 when a match starts: the match ID exists from then on.
const S2start = nextStart();
const S2 = synthReplay({ startTime: S2start, options: MP_OPTIONS, localIndex: 1, frames: 2400 });
await finishMatch(page, synthReplay({ startTime: S2start, options: MP_OPTIONS, localIndex: 1, frames: 0 }));
await waitFor(async () => (await state(page)).matchId !== null, 3000, 'match ID');
const mid = matchIdOf(st0.tab, S2start);
check((await state(page)).matchId === mid, 'a match ID = sha256(tab \\n startTime) appears as soon as the replay header does', JSON.stringify([(await state(page)).matchId, mid]));
await page.evaluate(() => window.gxTelemetry('{"seq":1,"k":"gauge","n":"logic.frame","v":4021}\n{"seq":2,"k":"span","n":"frame.logic","ms":2.7}'));
const tE = Date.now();
await throwError(page, 'Cannot read properties of undefined (joining ABCD-EFGH via https://x.example/?room=ABCD-EFGH&hc=SECRT-CODE1)');
await waitFor(async () => !!(await findErr(/Cannot read properties/))[0], 6000, 'error upload');
const [ek, ej] = await findErr(/Cannot read properties/);
check(!!ek && new RegExp(`^v1/errors/\\d{4}/\\d{2}/\\d{2}/68bd801/${st0.tab}/\\d{13}\\.json$`).test(ek), 'the error is stored under v1/errors/<date>/<build>/<tab>/', JSON.stringify(errKeys()));
check(ej.session === st0.tab && ej.matchId === mid && ej.frame === 4021 && ej.kind === 'uncaught error' && ej.n === 1 && ej.formatVersion === 2,
  'error envelope: tab ID, match ID, last logic frame, kind, n', JSON.stringify(ej).slice(0, 400));
check(/Cannot read properties of undefined/.test(ej.msg || '') && !/ABCD-EFGH|SECRT/.test(JSON.stringify(ej)), 'the room key and host code from the page URL arrive scrubbed', ej.msg);
check(/ABCD-EFGH/.test('Cannot read properties of undefined (joining ABCD-EFGH'), 'sabotage: the scrub oracle finds the room key in the raw message');

const t2 = Date.now();
await finishMatch(page, S2);
await page.evaluate(() => window.gxFlushUserData());   // a second flush (e.g. a save) must not re-send
await waitFor(() => posts(relay, t2, '/v1/replay').some((e) => e.status === 201), 8000, 'replay upload');
await sleep(800);
check((await state(page)).matchId === null, 'the match ID is cleared once the match\'s replay is handled');
const rp = posts(relay, t2, '/v1/replay');
check(rp.length === 1 && rp[0].status === 201, 'exactly one replay POST, stored (201)', JSON.stringify(rp));
check(rp.length === 1 && /^multipart\/form-data/.test(rp[0].contentType) && rp[0].referer === false && rp[0].cookie === false,
  'sent as multipart (no preflight), without Referer or cookies', JSON.stringify(rp[0]));
check(posts(relay, 0, '/v1/replay').length === 1, 'the replay already on disk at load was never sent');
const repKey = relay.r2.keys().find((k) => k.endsWith('.rep.gz')), jsonKey = relay.r2.keys().find((k) => k.endsWith('.json') && k.startsWith('v1/replays/'));
check(!!repKey && repKey.endsWith(`/68bd801/${st0.tab}/${mid}.rep.gz`) && /^v1\/replays\/\d{4}\/\d{2}\/\d{2}\//.test(repKey), 'stored under v1/replays/<date>/<build>/<tab>/<matchId>.rep.gz', repKey);
const up = gunzipSync(Buffer.from(await (await relay.r2.get(repKey)).arrayBuffer()));
const leaks = (buf) => [...MP_NAMES, 'Alice', 'Builder', 'C0A8B20A', 'C0A8B20B'].filter((n) => buf.includes(Buffer.from(Buffer.from(n, 'utf8').toString('latin1'), 'latin1')))
  .concat(buf.includes(Buffer.from('m\0e\0e\0t\0', 'latin1')) ? ['beacon text'] : []);
check(leaks(S2).length > 0, 'sabotage: the leak oracle finds the names in the ORIGINAL replay', JSON.stringify(leaks(S2)));
check(leaks(up).length === 0, 'the stored replay holds no player name, address or beacon text', JSON.stringify(leaks(up)));
check(up.toString('latin1').includes('S=HP1,1,8088,TT,1,3,0,-1,0:HP2,2,8088,TT,2,4,1,-1,0:CH,3,5,2,-1:HP4,1,8089,TT,4,6,3,1,0:O:X:X:X:;'), 'slot list rewritten to P1/P2/P4 with placeholder addresses');
check(up.equals(expectAnon(S2)), 'stored bytes = exactly the anonymiser\'s output (nothing else changed in transit)');
const side = await r2Json(relay, jsonKey);
check(side.formatVersion === 2 && side.session === st0.tab && side.matchId === mid && side.frames === 2400 && side.humans === 3 && side.localSlot === 1 && side.map === 'maps/tournament desert',
  'sidecar: v2, session = tab ID, match ID, frames, humans, local slot, map', JSON.stringify(side).slice(0, 300));
check(JSON.stringify(side.build) === JSON.stringify({ game: '68bd801', engine: 'f44cb21', dx8wasm: '1a2b3c4', date: '2026-12-13' }), 'sidecar: build stamp');
check(/^(Google Chrome|Chromium|Chrome)$/.test(side.browser.family) && /^\d+$/.test(side.browser.version), 'sidecar: browser family + major version only', JSON.stringify(side.browser));
check(!/ABCD-EFGH|SECRT|Alice|Zorblax|192\.168/.test(JSON.stringify(side)), 'sidecar holds no room key, host code, name or address');
check(!Object.values(await lsDump(page)).some((v) => v.includes(st0.tab)), 'the tab ID is not in localStorage');

const t3 = Date.now();
await finishMatch(page, synthReplay({ startTime: nextStart(), frames: 100 }));
await sleep(800);
check(posts(relay, t3).length === 0, 'a match under minFrames (300) is not sent');

console.log('part 2: retry, snapshots, error folding');
let failOnce = true;
relay.setHook((e) => (e.path === '/v1/replay' && failOnce ? (failOnce = false, 503) : null));
const t4 = Date.now();
await finishMatch(page, synthReplay({ startTime: nextStart() }));
await waitFor(() => posts(relay, t4).some((e) => e.status === 201), 12000, 'retried replay');
check(JSON.stringify(posts(relay, t4).map((e) => e.status)) === '[503,201]', 'a 503 is retried and then stored', JSON.stringify(posts(relay, t4)));
relay.setHook(null);

await page.evaluate(() => localStorage.setItem('gx-mp-name', 'Zorblax'));
const t5 = Date.now();
const snaps = await page.evaluate(() => [1, 2, 3, 4].map((i) => window.gxDataset.snapshot({ verdict: 'clicks reach the page but not SDL', n: i, who: 'Zorblax at 10.1.2.3', nested: { a: [1, 2, { b: 'C:\\Users\\me\\x' }] } })));
check(JSON.stringify(snaps) === '[true,true,true,false]', 'snapshot(): 3 accepted, the 4th rate-limited (false)', JSON.stringify(snaps));
await waitFor(() => posts(relay, t5, '/v1/snapshot').filter((e) => e.status === 201).length >= 3, 8000, 'snapshots');
await sleep(500);
const snapKeys = relay.r2.keys().filter((k) => k.startsWith('v1/snapshots/'));
check(snapKeys.length === 3 && snapKeys.every((k) => new RegExp(`^v1/snapshots/\\d{4}/\\d{2}/\\d{2}/68bd801/${st0.tab}/\\d{13}\\.json$`).test(k)), 'exactly 3 snapshots stored, under the snapshot key layout', JSON.stringify(snapKeys));
const sj = await (await relay.r2.get(snapKeys[0])).text();
check(!/Zorblax|10\.1\.2\.3|Users/.test(sj) && /clicks reach the page but not SDL/.test(sj), 'snapshot strings were scrubbed (name, IP, path removed; verdict kept)', sj.slice(0, 300));
check(posts(relay, t5, '/v1/snapshot').length === 3, 'the rate-limited 4th never left the page');

const t5b = Date.now();
await page.evaluate(() => { for (let i = 0; i < 5; i++) setTimeout(() => { throw new Error('same thing every frame'); }, 0); });
await waitFor(() => posts(relay, t5b, '/v1/error').some((e) => e.status === 201), 6000, 'folded error');
await sleep(1500);
const folded = posts(relay, t5b, '/v1/error');
const [, fj] = await findErr(/same thing every frame/);
check(folded.length === 1 && fj.n === 5 && fj.matchId === null && fj.frame === null, 'five repeats within 1 s fold into one request with n = 5 (no match: matchId and frame null)', JSON.stringify([folded.length, fj]));

const t5c = Date.now();
await page.evaluate(() => window.gxProblem.contextLost('webglcontextlost event on the canvas'));
await waitFor(async () => !!(await findErr(/webglcontextlost event/))[0], 6000, 'context loss upload');
const [, cj] = await findErr(/webglcontextlost event/);
check(cj.kind === 'webgl context lost' && posts(relay, t5c, '/v1/error').length === 1, 'a WebGL context loss (problem-report.js contextLost) is reported with kind "webgl context lost"', JSON.stringify(cj).slice(0, 200));

console.log('part 3: a second page load');
const tabs = [st0.tab];
await page.close();
page = await open(ctxA);
const st1 = await state(page);
check(/^[0-9a-f]{32}$/.test(st1.tab) && st1.tab !== st0.tab, 'a new page load has a NEW tab ID', JSON.stringify([st0.tab, st1.tab]));
tabs.push(st1.tab);
await baseline(page);
const t6 = Date.now();
await finishMatch(page, synthReplay({ startTime: nextStart() }));
await waitFor(() => posts(relay, t6, '/v1/replay').some((e) => e.status === 201), 8000, 'replay upload');
const sides = await Promise.all(relay.r2.keys().filter((k) => k.endsWith('.json') && k.startsWith('v1/replays/')).map((k) => r2Json(relay, k)));
check(new Set(sides.map((s) => s.session)).size === 2 && sides.every((s) => tabs.includes(s.session)), 'the two page loads\' replays carry different session (tab) IDs', JSON.stringify(sides.map((s) => s.session)));
check(!Object.values(await lsDump(page)).some((v) => tabs.some((t) => v.includes(t))), 'no tab ID is in localStorage');
check(!(await page.isVisible('#gxdatanotice')), 'the notice, dismissed once, is not shown again');

console.log('part 4: Turn off from the notice');
const ctxB = await newCtx();
page = await open(ctxB);
await baseline(page);
check(await page.isVisible('#gxdatanotice'), 'a new browser profile shows the notice');
let failSnap = true;
relay.setHook((e) => (e.path === '/v1/snapshot' && failSnap ? (failSnap = false, 503) : null));
const t7 = Date.now();
await page.evaluate(() => window.gxDataset.snapshot({ verdict: 'queued' }));
await waitFor(() => posts(relay, t7).some((e) => e.status === 503), 5000, 'first snapshot attempt');
relay.setHook(null);
check((await state(page)).queued === 1, 'one snapshot waits in the retry queue');
await page.click('#gxdataoff');
check(!(await page.isVisible('#gxdatanotice')), 'Turn off hides the notice');
check((await state(page)).queued === 0, 'Turn off drops what was queued');
const c1 = await choices(page);
check(c1 && c1.v === 1 && ALL.every((k) => c1.off.includes(k)) && c1.all === 1 && c1.notice === 1, 'gx-data-choices holds all four streams as off, all: 1 (later streams too) and notice: 1', JSON.stringify(c1));
const t8 = Date.now();
await finishMatch(page, synthReplay({ startTime: nextStart() }));
await throwError(page, 'after turn off');
check(!(await page.evaluate(() => window.gxDataset.snapshot({ a: 1 }))), 'snapshot() after Turn off returns false');
await sleep(6500);   // past the 5 s retry of the dropped snapshot, too
check(posts(relay, t8).length === 0 && foreign(t8).length === 0, 'after Turn off: a match, an error and a snapshot send 0 requests (relay log and interception)', JSON.stringify(posts(relay, t8)));
await page.reload(); await installFS(page); await baseline(page);
check(!(await page.isVisible('#gxdatanotice')), 'after a reload: no notice');
{ const s = await state(page); check(ALL.every((k) => !s.streams[k].active), 'after a reload: every stream still off', JSON.stringify(s.streams)); }
await openAbout(page);
check((await Promise.all(ALL.map((k) => page.isChecked(`#gxdata-${k}`)))).every((x) => !x), 'after a reload: every About checkbox is unticked');
const t9 = Date.now();
await finishMatch(page, synthReplay({ startTime: nextStart() }));
await throwError(page, 'still off');
await sleep(2500);
check(posts(relay, t9).length === 0, 'after a reload: still nothing sent', JSON.stringify(posts(relay, t9)));

console.log('part 5: per-stream choice in the About panel');
for (const k of ALL) await page.click(`#gxdata-${k}`);
await page.click('#gxdata-replays');
const c2 = await choices(page);
check(c2 && JSON.stringify(c2.off) === '["replays"]' && JSON.stringify(c2.on) === '["errors","watchdog","result"]' && c2.all === 1,
  'after Turn off, ticking moves a stream from off to on (all stays set); unticking moves it back', JSON.stringify(c2));
const s5 = await state(page);
check(!s5.streams.replays.active && s5.streams.errors.active && s5.streams.watchdog.active, 'only replays is inactive', JSON.stringify(s5.streams));
const t10 = Date.now();
await finishMatch(page, synthReplay({ startTime: nextStart() }));
await throwError(page, 'errors still on');
await waitFor(() => posts(relay, t10, '/v1/error').some((e) => e.status === 201), 6000, 'error upload');
await sleep(1000);
check(posts(relay, t10, '/v1/error').length === 1 && posts(relay, t10, '/v1/replay').length === 0, 'unticking only replays: the error is sent, the replay is not', JSON.stringify(posts(relay, t10)));
await page.click('#gxdataalloff');
{ const s = await state(page), c = await choices(page); check(ALL.every((k) => !s.streams[k].active && c.off.includes(k)) && c.all === 1, 'Turn all off in the About panel switches every stream off and writes all: 1', JSON.stringify(c)); }
await page.click('#gxdata-errors');
{ const s = await state(page), c = await choices(page);
  check(s.streams.errors.active && ['watchdog', 'replays', 'result'].every((k) => !s.streams[k].active) && c.all === 1 && JSON.stringify(c.on) === '["errors"]',
    'ticking one box after Turn all off: all stays, only that stream on (listed in on)', JSON.stringify(c)); }
// a phase-2 page's opt-out of a stream this page does not know survives this page's saves
await page.evaluate(() => { const c = JSON.parse(localStorage.getItem('gx-data-choices')); c.off.push('perf'); localStorage.setItem('gx-data-choices', JSON.stringify(c)); });
await page.reload(); await installFS(page); await openAbout(page);
await page.click('#gxdata-watchdog');
{ const c = await choices(page); check(c.off.includes('perf') && !c.off.includes('watchdog'), 'an unknown stream name in off survives load -> save', JSON.stringify(c)); }
await ctxB.close();

console.log('part 6: a build whose ceiling makes replays opt-in');
const ctxC = await newCtx();
page = await open(ctxC, '/optin.html' + URLQ);
await baseline(page);
await openAbout(page);
check((await state(page)).streams.replays.mode === 'optin' && !(await page.isChecked('#gxdata-replays')), 'replays is opt-in and unticked');
const t11 = Date.now();
await finishMatch(page, synthReplay({ startTime: nextStart() }));
await sleep(1500);
check(posts(relay, t11, '/v1/replay').length === 0, 'no replay before the box is ticked');
await page.click('#gxdata-replays');
const c3 = await choices(page);
check(c3 && JSON.stringify(c3.on) === '["replays"]' && c3.off.length === 0, 'ticking an opt-in stream stores it under on', JSON.stringify(c3));
const t12 = Date.now();
await finishMatch(page, synthReplay({ startTime: nextStart() }));
await waitFor(() => posts(relay, t12, '/v1/replay').some((e) => e.status === 201), 8000, 'opted-in replay');
check(posts(relay, t12, '/v1/replay').length === 1, 'after ticking, the next match\'s replay is sent');
await page.click('#gxdata-replays');
const c4 = await choices(page);
check(c4 && JSON.stringify(c4.off) === '["replays"]' && c4.on.length === 0, 'unticking moves it from on to off (the lists stay exclusive)', JSON.stringify(c4));
await ctxC.close();

console.log('part 7: the relay switches a stream off; 403 and daily budget');
const ctxD = await newCtx();
page = await open(ctxD, '/cfgoff.html' + URLQ);
const sD = await state(page);
check(sD.remote === 'ok' && sD.streams.errors.mode === 'off' && !sD.streams.errors.active && sD.streams.watchdog.active, 'STREAM_CONFIG errors off reaches the page', JSON.stringify(sD.streams.errors));
await openAbout(page);
check(!(await page.$('#gxdata-errors')) && !!(await page.$('#gxdata-watchdog')), 'the About panel lists no checkbox for a stream that is off');
const t13 = Date.now();
await throwError(page, 'relay says errors off');
await page.evaluate(() => window.gxDataset.snapshot({ verdict: 'witness' }));
await waitFor(() => posts(relayOff, t13, '/v1/snapshot').some((e) => e.status === 201), 5000, 'witness snapshot');
await sleep(1500);
check(posts(relayOff, t13, '/v1/error').length === 0, 'no error request after the config arrived', JSON.stringify(posts(relayOff, t13)));
check(posts(relayOff, t13, '/v1/snapshot').length === 1, 'sabotage: the same page DOES reach that relay (a snapshot went out)');
await ctxD.close();

const ctxE = await newCtx();
page = await open(ctxE);
relay.setHook((e) => (e.path === '/v1/error' ? 403 : e.path === '/v1/snapshot' ? { status: 429, error: 'daily budget' } : null));
const t14 = Date.now();
await throwError(page, 'first error');
await page.evaluate(() => window.gxDataset.snapshot({ verdict: 'budget' }));
await waitFor(async () => !(await state(page)).streams.errors.active && !(await state(page)).streams.watchdog.active, 6000, 'streams stopped');
relay.setHook(null);
const sE = await state(page);
check(!sE.streams.errors.active && !sE.streams.watchdog.active && sE.streams.replays.active, 'a 403 stops errors and a 429 "daily budget" stops watchdog, for this tab only', JSON.stringify(sE.streams));
await throwError(page, 'second error');
check(!(await page.evaluate(() => window.gxDataset.snapshot({ verdict: 'budget 2' }))), 'snapshot() refused after the budget answer');
await sleep(7000);   // past the 5 s retry: a 403 / budget answer is never retried
check(posts(relay, t14, '/v1/error').length === 1 && posts(relay, t14, '/v1/snapshot').length === 1, 'one request each, no retry, nothing after', JSON.stringify(posts(relay, t14)));
await ctxE.close();

console.log('part 8: relay unreachable, localStorage broken, old consent key');
{
  const ctx = await newCtx();
  await ctx.route(relay.url + '/**', (r) => r.abort());
  const p = await ctx.newPage();
  await p.goto(ORIGIN + '/' + URLQ);
  await waitFor(async () => (await p.evaluate(() => window.gxDataset.state().remote)) !== 'pending', 7000, 'config failure');
  const s = await p.evaluate(() => window.gxDataset.state());
  check(s.remote === 'failed' && ALL.every((k) => s.streams[k].active), 'relay unreachable: the build ceiling is used (all on)', JSON.stringify([s.remote, s.streams.errors]));
  const t = Date.now();
  await throwError(p, 'while the relay is down');
  await sleep(2000);
  check(posts(relay, t).length === 0, 'nothing reached the relay while it was down');
  await ctx.unroute(relay.url + '/**');
  await waitFor(() => posts(relay, t, '/v1/error').some((e) => e.status === 201), 10000, 'error after the relay returned');
  check(posts(relay, t, '/v1/error').filter((e) => e.status === 201).length === 1, 'the error is sent once the relay is back');
  await ctx.close();
}
{
  const ctx = await newCtx(() => {
    for (const k of ['getItem', 'setItem', 'removeItem', 'key', 'clear']) Storage.prototype[k] = function () { throw new Error('SecurityError: storage disabled'); };
  });
  const p = await open(ctx);
  await baseline(p);
  check(await p.isVisible('#gxdatanotice'), 'localStorage throwing: the notice still appears');
  await p.click('#gxdataoff');
  const t = Date.now();
  await finishMatch(p, synthReplay({ startTime: nextStart() }));
  await throwError(p, 'storage broken, turned off');
  await p.evaluate(() => window.gxDataset.snapshot({ a: 1 }));
  await sleep(2500);
  check(posts(relay, t).length === 0, 'localStorage throwing: Turn off still stops all sending for the tab', JSON.stringify(posts(relay, t)));
  await ctx.close();
}
{
  const ctx = await newCtx(() => { try { localStorage.setItem('gx-dataset-consent', JSON.stringify({ on: true, session: 'b'.repeat(32), prev: [] })); } catch (e) {} });
  const p = await ctx.newPage();
  await p.goto(ORIGIN + '/');
  await sleep(300);
  check(await p.evaluate(() => localStorage.getItem('gx-dataset-consent')) === null, 'the old gx-dataset-consent key is removed on load');
  await ctx.close();
}

console.log('part 9: errors in a storm, pagehide flush with keepalive');
{
  const ctx = await newCtx();
  // Forced 201s: past the relay's 10/min burst limit, to count what the page sends. Counted from
  // before the load, as the page's own load-time errors use up the same per-tab allowance.
  relay.setHook((e) => (e.path === '/v1/error' ? 201 : null));
  const t = Date.now();
  const p = await open(ctx);
  await p.evaluate(() => { for (let i = 0; i < 30; i++) setTimeout(() => { throw new Error('storm ' + i); }, i * 5); });
  await sleep(4000);
  relay.setHook(null);
  check(posts(relay, t, '/v1/error').length === 20, '30 distinct thrown errors (plus the page\'s own) -> exactly 20 requests from the tab (maxPerTab)', String(posts(relay, t, '/v1/error').length));
  check(posts(relay, 0, '/v1/error').length >= 20, 'sabotage: the request counter does see error requests');

  let first = true;
  relay.setHook((e) => (e.path === '/v1/snapshot' && first ? (first = false, 503) : null));
  const t2 = Date.now();
  await p.evaluate(() => window.gxDataset.snapshot({ verdict: 'before unload' }));
  await waitFor(() => posts(relay, t2).some((e) => e.status === 503), 5000, 'first snapshot attempt');
  await p.goto('about:blank');                  // pagehide: the queued snapshot goes out with keepalive
  await waitFor(() => posts(relay, t2).some((e) => e.status === 201), 5000, 'keepalive snapshot');
  relay.setHook(null);
  const l = posts(relay, t2);
  check(JSON.stringify(l.map((e) => e.status)) === '[503,201]', 'pagehide delivered the queued snapshot (keepalive) after a failed attempt', JSON.stringify(l));
  check(l.length === 2 && l[1].at - l[0].at < 4000, 'it arrived before the 5 s retry timer could have fired (and that page is gone): the pagehide path sent it', JSON.stringify(l.map((e) => e.at - t2)));
  await ctx.close();
}

console.log('part 9b: send-time result gating, slow relay, in-flight abort');
{
  const ctx = await newCtx();
  const p = await open(ctx);
  await baseline(p);
  const cnt = { unitsBuilt: 12, unitsLost: 3, unitsDestroyed: 7, buildingsBuilt: 5, buildingsLost: 1, buildingsDestroyed: 2, moneyEarned: 9000, moneySpent: 8000 };
  const RESULT = { slots: [{ slot: 0, outcome: 'won', ...cnt }, { slot: 1, outcome: 'lost', ...cnt }] };
  const sideFor = async (tab, start) => { const k = relay.r2.keys().find((x) => x.startsWith('v1/replays/') && x.endsWith(`/${tab}/${matchIdOf(tab, start)}.json`)); return k ? r2Json(relay, k) : null; };
  const tab = (await state(p)).tab;
  // Control: with result active, the engine's result rides with the replay.
  const s1 = nextStart(), t1 = Date.now();
  await p.evaluate((r) => window.gxDataset.matchResult(JSON.stringify(r)), RESULT);
  await finishMatch(p, synthReplay({ startTime: s1 }));
  await waitFor(() => posts(relay, t1, '/v1/replay').some((e) => e.status === 201), 8000, 'replay with result');
  const sc1 = await sideFor(tab, s1);
  check(sc1 && JSON.stringify(sc1.result) === JSON.stringify(RESULT), 'sabotage: with result active, the stored sidecar carries the result', JSON.stringify(sc1 && sc1.result));
  // I1: the replay waits for a retry; the player unticks "Match results" meanwhile.
  let once = true;
  relay.setHook((e) => (e.path === '/v1/replay' && once ? (once = false, 503) : null));
  const s2 = nextStart(), t2 = Date.now();
  await p.evaluate((r) => window.gxDataset.matchResult(JSON.stringify(r)), RESULT);
  await finishMatch(p, synthReplay({ startTime: s2 }));
  await waitFor(() => posts(relay, t2).some((e) => e.status === 503), 5000, 'first replay attempt');
  await openAbout(p);
  await p.click('#gxdata-result');
  await waitFor(() => posts(relay, t2, '/v1/replay').some((e) => e.status === 201), 12000, 'retried replay');
  relay.setHook(null);
  const sc2 = await sideFor(tab, s2);
  check(sc2 && !('result' in sc2), 'unticking "Match results" while the replay waits for a retry: the stored sidecar has no result', JSON.stringify(sc2 && sc2.result));
  await ctx.close();
}

console.log('part 9c: the engine\'s window.gxMatchResult hook (RecorderClass::stopRecording)');
{
  const ctx = await newCtx();
  const p = await open(ctx);
  await baseline(p);
  const tab = (await state(p)).tab;
  const cnt = { unitsBuilt: 21, unitsLost: 4, unitsDestroyed: 9, buildingsBuilt: 6, buildingsLost: 0, buildingsDestroyed: 3, moneyEarned: 15000, moneySpent: 14200 };
  const RESULT = { slots: [{ slot: 0, outcome: 'won', ...cnt }, { slot: 1, outcome: 'lost', ...cnt, moneyEarned: 0 }] };
  const sideFor = async (start) => { const k = relay.r2.keys().find((x) => x.startsWith('v1/replays/') && x.endsWith(`/${tab}/${matchIdOf(tab, start)}.json`)); return k ? r2Json(relay, k) : null; };
  // What the engine does at match end: gxMatchResult(json), then (file closed) gxFlushUserData().
  const engineEnd = async (json, buf) => { await p.evaluate(([j, b64]) => { window.gxMatchResult(j); window.__putReplay(b64); window.gxFlushUserData(); }, [json, buf.toString('base64')]); };
  const stored = async (start, t) => { await waitFor(() => posts(relay, t, '/v1/replay').some((e) => e.status === 201), 8000, 'replay stored'); return sideFor(start); };
  check(await p.evaluate(() => typeof window.gxMatchResult) === 'function', 'a relay build defines window.gxMatchResult');

  const s1 = nextStart(), t1 = Date.now();
  await engineEnd(JSON.stringify(RESULT), synthReplay({ startTime: s1 }));
  const sc1 = await stored(s1, t1);
  check(sc1 && JSON.stringify(sc1.result) === JSON.stringify(RESULT), 'gxMatchResult then gxFlushUserData: the stored sidecar carries that result', JSON.stringify(sc1 && sc1.result));

  const s2 = nextStart(), t2 = Date.now();
  await engineEnd('{"slots":[{"slot":0,', synthReplay({ startTime: s2 }));
  const sc2 = await stored(s2, t2);
  check(sc2 && !('result' in sc2), 'malformed JSON from the engine: the replay is still sent, without a result', JSON.stringify(sc2));

  const s3 = nextStart(), t3 = Date.now();
  const openSlot = { slots: [...RESULT.slots, { slot: 2, outcome: 'none', ...cnt }] };   // slot 2 is open in the synth replay
  await engineEnd(JSON.stringify(openSlot), synthReplay({ startTime: s3 }));
  const sc3 = await stored(s3, t3);
  check(sc3 && !('result' in sc3), 'a result naming an open slot: the replay is still sent, without a result', JSON.stringify(sc3));

  // A result with no replay after it: nothing is sent, and it does not ride with a later replay.
  const t4 = Date.now();
  await p.evaluate((j) => { window.gxMatchResult(j); window.gxFlushUserData(); }, JSON.stringify(RESULT));
  await sleep(1500);
  check(posts(relay, t4).length === 0, 'a result with no following replay sends nothing', JSON.stringify(posts(relay, t4)));
  const s5 = nextStart(), t5 = Date.now();
  await finishMatch(p, synthReplay({ startTime: s5 }));
  const sc5 = await stored(s5, t5);
  check(sc5 && !('result' in sc5), '...and it is dropped: the next match (no result of its own) is sent without it', JSON.stringify(sc5 && sc5.result));

  // "Match results" unticked: the engine still reports, the sidecar has no result.
  await openAbout(p);
  await p.click('#gxdata-result');
  const s6 = nextStart(), t6 = Date.now();
  await engineEnd(JSON.stringify(RESULT), synthReplay({ startTime: s6 }));
  const sc6 = await stored(s6, t6);
  check(sc6 && !('result' in sc6), 'with "Match results" unticked: the replay is sent, its sidecar has no result', JSON.stringify(sc6 && sc6.result));
  await ctx.close();
}
{
  // I2b: a replay in flight on a slow link, then 20 distinct errors: the replay is still stored.
  const ctx = await newCtx();
  const p = await open(ctx);
  await baseline(p);
  const tab = (await state(p)).tab;
  relay.setHook((e) => (e.path === '/v1/replay' ? { delay: 4000 } : e.path === '/v1/error' ? { delay: 4000, status: 201 } : null));
  const s1 = nextStart(), t1 = Date.now();
  await finishMatch(p, synthReplay({ startTime: s1 }));
  await waitFor(() => relay.log.some((e) => e.at >= t1 && e.path === '/v1/replay'), 5000, 'replay arriving');
  await p.evaluate(() => { for (let i = 0; i < 20; i++) setTimeout(() => { throw new Error('slow link ' + i); }, i * 5); });
  await waitFor(() => posts(relay, t1, '/v1/replay').some((e) => e.status === 201), 15000, 'slow replay stored');
  relay.setHook(null);
  const st = posts(relay, t1, '/v1/replay').map((e) => e.status);
  check(JSON.stringify(st) === '[201]' && relay.r2.keys().some((k) => k.endsWith(`/${tab}/${matchIdOf(tab, s1)}.rep.gz`)),
    'a replay in flight on a slow relay survives 20 errors queued behind it (stored, not aborted, not re-sent)', JSON.stringify(st));
  await ctx.close();
}
{
  // Turn off while an upload is in flight: it is aborted and nothing is stored.
  const ctx = await newCtx();
  const p = await open(ctx);
  await baseline(p);
  const tab = (await state(p)).tab;
  relay.setHook((e) => (e.path === '/v1/replay' ? { delay: 3000 } : null));
  const s1 = nextStart(), t1 = Date.now();
  await finishMatch(p, synthReplay({ startTime: s1 }));
  await waitFor(() => relay.log.some((e) => e.at >= t1 && e.path === '/v1/replay'), 5000, 'replay arriving');
  await p.click('#gxdataoff');
  await sleep(4500);
  relay.setHook(null);
  const l = relay.log.filter((e) => e.at >= t1 && e.path === '/v1/replay');
  check(l.length === 1 && l[0].status === 499 && !relay.r2.keys().some((k) => k.includes(`/${tab}/`) && k.startsWith('v1/replays/')),
    'Turn off aborts the replay upload in flight: the relay never handles it, nothing stored', JSON.stringify(l));
  await ctx.close();
}

{
  // Scrub fails closed; a multi-MB message costs a bounded scrub and arrives clipped.
  const ctx = await newCtx();
  const p = await open(ctx);
  const t1 = Date.now();
  const r = await p.evaluate(() => {
    const big = 'x'.repeat(5e6) + ' ABCD-EFGH';
    const t = performance.now();
    window.gxDataset.error({ kind: 'engine error line', msg: big, loc: '', stack: '' });
    return performance.now() - t;
  });
  await waitFor(() => posts(relay, t1, '/v1/error').some((e) => e.status === 201), 6000, 'big error');
  check(r < 200 && posts(relay, t1, '/v1/error').length === 1, `a 5 MB error message is handled in ${Math.round(r)} ms and sent once, clipped (the relay accepted it)`);
  await sleep(300);
  const t2 = Date.now();
  const res = await p.evaluate(() => {
    window.gxProblem.scrub = () => { throw new Error('scrub broken'); };
    return [window.gxDataset.error({ kind: 'uncaught error', msg: 'room ABCD-EFGH', loc: '', stack: '' }), window.gxDataset.snapshot({ who: 'ABCD-EFGH' })];
  });
  await sleep(2000);
  check(JSON.stringify(res) === '[false,false]' && posts(relay, t2).length === 0, 'scrub throwing: the error and the snapshot are dropped, nothing sent raw', JSON.stringify([res, posts(relay, t2)]));
  await ctx.close();
}

{
  // A secret straddling the 4096-char pre-clip: the part before the cut must not leak.
  const ctx = await newCtx();
  const p = await open(ctx);
  const KEY = 'ABCD-EFGH';                                  // the room key in the page URL
  const frag6 = (t) => { const out = []; for (let i = 0; i + 6 <= KEY.length; i++) if (t.includes(KEY.slice(i, i + 6))) out.push(KEY.slice(i, i + 6)); return out; };
  const text = 'x'.repeat(4090) + KEY + ' tail';            // 'ABCD-E' before position 4096, 'FGH' after
  check(frag6(text.slice(0, 4096)).length > 0, 'sabotage: the fragment oracle finds the key\'s first 6 chars before the cut');
  const t1 = Date.now();
  await p.evaluate((x) => { window.gxDataset.error({ kind: 'uncaught error', msg: x, loc: '', stack: x }); window.gxDataset.snapshot({ verdict: 'boundary', s: x }); }, text);
  await waitFor(() => posts(relay, t1, '/v1/error').some((e) => e.status === 201) && posts(relay, t1, '/v1/snapshot').some((e) => e.status === 201), 6000, 'boundary uploads');
  const tab = (await state(p)).tab;
  const ek = relay.r2.keys().find((k) => k.startsWith('v1/errors/') && k.includes(`/${tab}/`));
  const errs = await Promise.all(relay.r2.keys().filter((k) => k.startsWith('v1/errors/') && k.includes(`/${tab}/`)).map((k) => r2Json(relay, k)));
  const e = errs.find((j) => j.msg.startsWith('xxxx'));
  const sk = relay.r2.keys().find((k) => k.startsWith('v1/snapshots/') && k.includes(`/${tab}/`));
  const snapS = sk ? (await r2Json(relay, sk)).snapshot.s : null;
  check(!!ek && !!e && typeof snapS === 'string' && frag6(e.msg).length === 0 && frag6(e.stack).length === 0 && frag6(snapS).length === 0,
    'a room key straddling the pre-clip: no 6+ char piece of it in the sent msg, stack or snapshot string', JSON.stringify([e && frag6(e.msg + e.stack), snapS && frag6(snapS)]));
  await ctx.close();
}

console.log('part 9d: config re-fetched every 10 minutes; choices follow other tabs');
{
  const relayR = await startLocalRelay({ origins: [ORIGIN] });
  pages['/refresh.html'] = gameHtml({ ...base, datasetRelayUrl: relayR.url });
  const ctxR = await newCtx();
  // Fake timers (natural flow until fastForward) and no HTTP cache: the relay's max-age=300 would
  // otherwise answer the re-fetch from the cache, since only the page's clock jumps.
  page = await open(ctxR, '/refresh.html' + URLQ, async (p) => {
    await p.clock.install();
    const cdp = await ctxR.newCDPSession(p); await cdp.send('Network.enable'); await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  });
  const gets = () => relayR.log.filter((e) => e.method === 'GET' && e.path === '/v1/config').length;
  check(gets() === 1 && (await state(page)).streams.replays.active, 'one config fetch at load; replays active');
  relayR.setStreamConfig('{"replays":{"mode":"off"}}');
  await page.clock.fastForward('09:00');
  await sleep(500);
  check(gets() === 1, 'no re-fetch before 10 minutes');
  await page.clock.fastForward('01:05');
  await waitFor(async () => (await state(page)).streams.replays.mode === 'off', 5000, 'refreshed config applied');
  const sR = await state(page);
  check(gets() === 2 && sR.streams.replays.mode === 'off' && !sR.streams.replays.active && sR.streams.errors.active, 'after 10 minutes the config is re-fetched and applied (replays now off)', JSON.stringify({ gets: gets(), r: sR.streams.replays }));
  relayR.setStreamConfig(undefined);
  await ctxR.close(); await relayR.close();

  const ctxS = await newCtx();
  const pA = await open(ctxS), pB = await open(ctxS);
  check((await state(pA)).streams.errors.active && (await state(pB)).streams.errors.active, 'two tabs, both collecting');
  await pA.click('#gxdataoff');
  await waitFor(async () => !(await state(pB)).streams.errors.active, 3000, 'the other tab follows');
  const sB = await state(pB);
  check(ALL.every((k) => !sB.streams[k].active), 'Turn off in one tab stops every stream in the other tab (storage event)', JSON.stringify(sB.streams));
  await openAbout(pA); await pA.click('#gxdata-errors');
  await waitFor(async () => (await state(pB)).streams.errors.active, 3000, 'the other tab follows the tick');
  check((await state(pB)).streams.errors.active && !(await state(pB)).streams.replays.active, '...and a tick there turns only that stream back on here');
  await ctxS.close();
}

console.log('part 10: oracle self-checks (sabotage)');
{
  // The interception oracle must see a request if one is made.
  const ctx = await newCtx();
  const p2 = await ctx.newPage();
  await p2.goto(ORIGIN + '/');
  await sleep(500);
  const t8 = Date.now();
  await p2.evaluate((u) => fetch(u + '/v1/snapshot', { method: 'POST', body: 'x' }).catch(() => {}), relay.url);
  await sleep(800);
  check(foreign(t8).length >= 1 && posts(relay, t8).length >= 1, 'sabotage: a deliberate request IS caught by both witnesses (browser + relay log)');
  await ctx.close();
}

await browser.close(); await relay.close(); await relayOff.close(); server.close();
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: dataset page -- ${checks - failures.length}/${checks} checks passed`);
process.exit(failures.length ? 1 : 0);
