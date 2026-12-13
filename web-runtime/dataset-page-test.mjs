// SPDX-License-Identifier: GPL-3.0-or-later
// Opt-in gameplay dataset, page side, without the engine: the REAL game page (web/game-html.mjs,
// built with a relay URL) in headless Chromium, talking to the REAL relay Worker run under Node
// (relay/local-relay.mjs). The engine's two touch points are simulated: Module.FS (a small fake
// holding /gxuser/Replays/00000000.rep, built in the engine's byte layout by synth-replay.mjs) and
// the engine's "replay closed" call to window.gxFlushUserData(). dataset-e2e-test.mjs does the
// same against the real engine on a GPU.
//
// What is proven, each by a value the relay stored or a request the browser made:
//   consent  default OFF; with it off a finished match and snapshot() send NOTHING (relay log AND
//            browser request interception both empty); turned on by clicking the About toggle;
//            a 128-bit session ID shown in the panel; withdrawn -> sending stops; on again -> a NEW ID.
//   replay   only matches that finish while consent is on, not the one already on disk at load,
//            not one under MIN_FRAMES; exactly one upload per match; names -> P1..P8, addresses and
//            beacon text gone, stored bytes = the anonymiser's output; sidecar fields; no Referer,
//            no cookies; a 503 is retried; pagehide sends what is queued with keepalive.
//   snapshot stored when on (strings scrubbed), dropped when off, at most 3 per page load.
// Plus sabotage: each oracle is shown to fail on a broken input.
// Usage: node web-runtime/dataset-page-test.mjs
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import vm from 'node:vm';
import { chromium } from 'playwright';
import { gameHtml } from '../web/game-html.mjs';
import { startLocalRelay } from '../relay/local-relay.mjs';
import { synthReplay, MP_OPTIONS, MP_NAMES } from './dataset/synth-replay.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let checks = 0; const failures = [];
const check = (ok, msg, extra) => { checks++; console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`); if (!ok) failures.push(msg); return ok; };

// ---- the page server ----
const server = createServer((q, s) => {
  const p = new URL(q.url, 'http://x').pathname;
  if (p === '/' || p === '/index.html') { s.writeHead(200, { 'Content-Type': 'text/html' }).end(html); return; }
  const f = p.startsWith('/mp/') ? join(repo, 'web-mp', p.slice(4)) : join(repo, 'web', p.slice(1));
  if (/^\/(mp\/)?[a-z0-9-]+\.js$/.test(p) && existsSync(f)) { s.writeHead(200, { 'Content-Type': 'text/javascript' }).end(readFileSync(f)); return; }
  s.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const relay = await startLocalRelay({ origins: [ORIGIN] });
const build = { game: '68bd801', engine: 'f44cb21', sdk: '1a2b3c4', date: '2026-12-13' };
const html = gameHtml({ arguments: [], mpPrefix: 'mp/', localBroker: false, coiServiceWorker: false, build, datasetRelayUrl: relay.url });

// The page's own anonymiser, for the expected bytes.
const vctx = {}; vm.createContext(vctx); vm.runInContext(readFileSync(join(repo, 'web', 'dataset-replay.js'), 'utf8'), vctx);
const expectAnon = (buf) => Buffer.from(vctx.GXDatasetReplay.anonymise(new Uint8Array(buf)).bytes);

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext();
const page = await ctx.newPage();
const requests = [];
ctx.on('request', (r) => requests.push({ url: r.url(), method: r.method(), at: Date.now() }));
const foreign = (since = 0) => requests.filter((r) => r.at >= since && !r.url.startsWith(ORIGIN + '/') && !r.url.startsWith('data:') && !r.url.startsWith('blob:'));
const relayPosts = (since = 0) => relay.log.filter((e) => e.at >= since);
page.on('console', (m) => { const t = m.text(); if (t.startsWith('[gxdataset]')) console.log('     page: ' + t); });

// Fake engine FS + replay writer. A replay "finishes" when we write it with frames > 0 and call
// gxFlushUserData(), which is exactly what RecorderClass::stopRecording does.
await page.goto(ORIGIN + '/?room=ABCD-EFGH&hc=SECRT-CODE1');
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
const finishMatch = async (buf) => { await page.evaluate((b64) => { window.__putReplay(b64); window.gxFlushUserData(); }, buf.toString('base64')); };
const state = () => page.evaluate(() => window.gxDataset.state());
async function waitFor(pred, ms, what) { const dl = Date.now() + ms; while (Date.now() < dl) { if (await pred()) return true; await sleep(100); } console.log(`     (timed out waiting for ${what})`); return false; }
const openAbout = async () => { if (await page.isHidden('#gxabout')) await page.click('#gxaboutbtn'); };

console.log('part 1: the page as shipped, consent untouched');
check(await page.evaluate(() => typeof window.gxDataset === 'object' && typeof window.gxDataset.snapshot === 'function'), 'window.gxDataset is defined in a dataset build');
await openAbout();
check(await page.isVisible('#gxdataset'), 'the About panel shows the consent toggle');
check(!(await page.isChecked('#gxdataset')), 'the toggle is OFF by default');
const label = await page.textContent('#gxdatasetrow label');
check(/Share anonymous gameplay data \(match replays\) to help research and train game-playing AI/.test(label), 'toggle label is the consent text', label);
check(/deleted|delete/i.test(await page.textContent('#gxdatasetrow details')), 'the note says how to request deletion');
check((await state()).on === false && (await state()).session === null, 'state: off, no session ID');

// Baseline: a replay from an earlier session is on disk at load.
const OLD = synthReplay({ startTime: 1765600000 });
await finishMatch(OLD);
const t1 = Date.now();
const S1 = synthReplay({ startTime: 1765600100, options: MP_OPTIONS, localIndex: 1 });
await finishMatch(S1);
check(!(await page.evaluate(() => window.gxDataset.snapshot({ verdict: 'x' }))), 'snapshot() with consent off returns false');
await sleep(1500);
check(relayPosts(t1).length === 0, 'consent OFF: the relay received 0 requests (relay log)', JSON.stringify(relayPosts(t1)));
check(foreign(t1).length === 0, 'consent OFF: the browser made 0 requests to any other origin (interception)', JSON.stringify(foreign(t1)));
check(foreign(0).length === 0, 'consent OFF: 0 foreign requests since page load', JSON.stringify(foreign(0).slice(0, 3)));
check((await state()).stats.skipped === 1, 'the match that finished with consent off was seen and skipped');

console.log('part 2: consent ON (clicked in the About panel)');
await page.click('#gxdataset');
const st1 = await state();
check(st1.on === true && /^[0-9a-f]{32}$/.test(st1.session), 'clicking the toggle turns consent on with a 128-bit hex session ID', JSON.stringify(st1));
check((await page.textContent('#gxdatasetid')).includes(st1.session), 'the session ID is shown in the panel');
const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('gx-dataset-consent')));
check(stored.on === true && stored.session === st1.session, 'consent and session ID are stored per browser (localStorage)');
await page.evaluate(() => window.gxFlushUserData());
await sleep(800);
check(relay.log.filter((e) => e.path === '/v1/replay').length === 0, 'the match that finished BEFORE consent is not sent afterwards');

const t2 = Date.now();
const S2 = synthReplay({ startTime: 1765600200, options: MP_OPTIONS, localIndex: 1, frames: 2400 });
await finishMatch(S2);
await page.evaluate(() => window.gxFlushUserData());   // a second flush (e.g. a save) must not re-send
await waitFor(() => relay.log.some((e) => e.path === '/v1/replay' && e.status === 201), 8000, 'replay upload');
await sleep(800);
const rp = relay.log.filter((e) => e.at >= t2 && e.path === '/v1/replay');
check(rp.length === 1 && rp[0].status === 201, 'exactly one replay POST, stored (201)', JSON.stringify(rp));
check(rp.length === 1 && /^multipart\/form-data/.test(rp[0].contentType) && rp[0].referer === false && rp[0].cookie === false,
  'sent as multipart (no preflight), without Referer or cookies', JSON.stringify(rp[0]));
const keys = relay.r2.keys();
const repKey = keys.find((k) => k.endsWith('.rep.gz')), jsonKey = keys.find((k) => k.endsWith('.json') && k.startsWith('v1/replays/'));
check(!!repKey && new RegExp(`^v1/replays/\\d{4}/\\d{2}/\\d{2}/68bd801/${st1.session}/[0-9a-f]{32}\\.rep\\.gz$`).test(repKey), 'stored under v1/replays/<date>/<build>/<session>/<matchId>.rep.gz', repKey);
const up = gunzipSync(Buffer.from(await (await relay.r2.get(repKey)).arrayBuffer()));
const leaks = (buf) => [...MP_NAMES, 'Alice', 'Builder', 'C0A8B20A', 'C0A8B20B'].filter((n) => buf.includes(Buffer.from(Buffer.from(n, 'utf8').toString('latin1'), 'latin1')))
  .concat(buf.includes(Buffer.from('m\0e\0e\0t\0', 'latin1')) ? ['beacon text'] : []);
check(leaks(S2).length > 0, 'sabotage: the leak oracle finds the names in the ORIGINAL replay', JSON.stringify(leaks(S2)));
check(leaks(up).length === 0, 'the stored replay holds no player name, address or beacon text', JSON.stringify(leaks(up)));
check(up.toString('latin1').includes('S=HP1,1,8088,TT,1,3,0,-1,0:HP2,2,8088,TT,2,4,1,-1,0:CH,3,5,2,-1:HP4,1,8089,TT,4,6,3,1,0:O:X:X:X:;'), 'slot list rewritten to P1/P2/P4 with placeholder addresses');
check(up.equals(expectAnon(S2)), 'stored bytes = exactly the anonymiser\'s output (nothing else changed in transit)');
const side = JSON.parse(await (await relay.r2.get(jsonKey)).text());
check(side.session === st1.session && side.frames === 2400 && side.humans === 3 && side.localSlot === 1 && side.map === 'maps/tournament desert',
  'sidecar: session, frames, humans, local slot, map', JSON.stringify(side).slice(0, 300));
check(JSON.stringify(side.build) === JSON.stringify({ game: '68bd801', engine: 'f44cb21', dx8wasm: '1a2b3c4', date: '2026-12-13' }), 'sidecar: build stamp');
check(/^(Google Chrome|Chromium|Chrome)$/.test(side.browser.family) && /^\d+$/.test(side.browser.version), 'sidecar: browser family + major version only', JSON.stringify(side.browser));
check(!/ABCD-EFGH|SECRT|Alice|Zorblax|192\.168/.test(JSON.stringify(side)), 'sidecar holds no room key, host code, name or address');

const t3 = Date.now();
await finishMatch(synthReplay({ startTime: 1765600300, frames: 100 }));
await sleep(800);
check(relay.log.filter((e) => e.at >= t3).length === 0, 'a match under 300 frames is not sent');

console.log('part 3: retry, snapshots');
let failOnce = true;
relay.setHook((e) => (e.path === '/v1/replay' && failOnce ? (failOnce = false, 503) : null));
const t4 = Date.now();
await finishMatch(synthReplay({ startTime: 1765600400 }));
await waitFor(() => relay.log.some((e) => e.at >= t4 && e.status === 201), 12000, 'retried replay');
const rr = relay.log.filter((e) => e.at >= t4).map((e) => e.status);
check(JSON.stringify(rr) === '[503,201]', 'a 503 is retried and then stored', JSON.stringify(rr));
relay.setHook(null);

await page.evaluate(() => localStorage.setItem('gx-mp-name', 'Zorblax'));
const t5 = Date.now();
const snaps = await page.evaluate(() => [1, 2, 3, 4].map((i) => window.gxDataset.snapshot({ verdict: 'clicks reach the page but not SDL', n: i, who: 'Zorblax at 10.1.2.3', nested: { a: [1, 2, { b: 'C:\\Users\\me\\x' }] } })));
check(JSON.stringify(snaps) === '[true,true,true,false]', 'snapshot(): 3 accepted, the 4th rate-limited (false)', JSON.stringify(snaps));
await waitFor(() => relay.log.filter((e) => e.at >= t5 && e.path === '/v1/snapshot' && e.status === 201).length >= 3, 8000, 'snapshots');
await sleep(500);
const snapKeys = relay.r2.keys().filter((k) => k.startsWith('v1/snapshots/'));
check(snapKeys.length === 3 && snapKeys.every((k) => new RegExp(`^v1/snapshots/\\d{4}/\\d{2}/\\d{2}/68bd801/${st1.session}/\\d{13}\\.json$`).test(k)), 'exactly 3 snapshots stored, under the snapshot key layout', JSON.stringify(snapKeys));
const sj = await (await relay.r2.get(snapKeys[0])).text();
check(!/Zorblax|10\.1\.2\.3|Users/.test(sj) && /clicks reach the page but not SDL/.test(sj), 'snapshot strings were scrubbed (name, IP, path removed; verdict kept)', sj.slice(0, 300));
check(relay.log.filter((e) => e.at >= t5 && e.path === '/v1/snapshot').length === 3, 'the rate-limited 4th never left the page');

console.log('part 4: withdraw, then opt in again');
const oldSession = st1.session;
await openAbout();
await page.click('#gxdataset');
const st2 = await state();
check(st2.on === false && st2.session === null, 'unticking withdraws consent');
check((await page.textContent('#gxdatasetprev')).includes(oldSession), 'the withdrawn session ID stays listed for a deletion request');
const t6 = Date.now();
await finishMatch(synthReplay({ startTime: 1765600500 }));
check(!(await page.evaluate(() => window.gxDataset.snapshot({ a: 1 }))), 'snapshot() after withdrawal returns false');
await sleep(1500);
check(relay.log.filter((e) => e.at >= t6).length === 0 && foreign(t6).length === 0, 'after withdrawal: 0 requests');
await page.click('#gxdataset');
const st3 = await state();
check(st3.on && /^[0-9a-f]{32}$/.test(st3.session) && st3.session !== oldSession, 'opting in again creates a NEW session ID');

console.log('part 5: pagehide flush with keepalive');
await page.reload();                             // a fresh page load: the 3-per-page snapshot budget is back
check((await state()).session === st3.session, 'consent and session ID survive a reload');
let first = true;
relay.setHook((e) => (e.path === '/v1/snapshot' && first ? (first = false, 503) : null));
const t7 = Date.now();
await page.evaluate(() => window.gxDataset.snapshot({ verdict: 'before unload' }));
await waitFor(() => relay.log.some((e) => e.at >= t7 && e.status === 503), 5000, 'first snapshot attempt');
await page.goto('about:blank');                  // pagehide: the queued snapshot goes out with keepalive
await waitFor(() => relay.log.some((e) => e.at >= t7 && e.status === 201), 5000, 'keepalive snapshot');
check(JSON.stringify(relay.log.filter((e) => e.at >= t7).map((e) => e.status)) === '[503,201]', 'pagehide delivered the queued snapshot (keepalive) after a failed attempt',
  JSON.stringify(relay.log.filter((e) => e.at >= t7)));
{ const l = relay.log.filter((e) => e.at >= t7);
  check(l.length === 2 && l[1].at - l[0].at < 4000, 'it arrived before the 5 s retry timer could have fired (and that page is gone): the pagehide path sent it', JSON.stringify(l.map((e) => e.at - t7))); }

console.log('part 6: oracle self-checks (sabotage)');
{
  // The interception oracle must see a request if one is made.
  const p2 = await ctx.newPage();
  await p2.goto(ORIGIN + '/');
  const t8 = Date.now();
  await p2.evaluate((u) => fetch(u + '/v1/snapshot', { method: 'POST', body: 'x' }).catch(() => {}), relay.url);
  await sleep(800);
  check(foreign(t8).length >= 1 && relay.log.some((e) => e.at >= t8), 'sabotage: a deliberate request IS caught by both witnesses (browser + relay log)');
  await p2.close();
}

await browser.close(); await relay.close(); server.close();
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: dataset page -- ${checks - failures.length}/${checks} checks passed`);
process.exit(failures.length ? 1 : 0);
