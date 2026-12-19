// SPDX-License-Identifier: GPL-3.0-or-later
// Anonymous field data (on by default), end to end on the REAL engine and a real GPU (CI_HEAVY):
//
//   A. A static site built WITH DATASET_RELAY_URL pointing at the real relay Worker run locally
//      (relay/local-relay.mjs, in-memory R2 mirrored to disk), served the way a static host serves it.
//      The player name is seeded into /gxuser/Skirmish.ini as a distinctive secret before boot.
//        0. collection is on without any click (replays + result active, a tab ID, the notice
//           shown); window.gxMatchResult exists and is wrapped by a spy.
//        1. snapshot() x4 -> exactly 3 stored.
//        2. "Match replays" unticked in the About panel: main menu -> SOLO PLAY -> SKIRMISH -> START,
//           play, ESC -> EXIT -> YES. The engine closes the replay. Oracle: no replay upload; the
//           spy saw the engine's gxMatchResult call (so the spy works).
//        3. ticked again; a second match, long enough for playback to compare CRCs twice (>1200
//           frames), ended the same way. Oracle: exactly one replay object + one sidecar in R2; the
//           stored replay = the page's anonymiser applied to the engine's own file (read out of
//           MEMFS), with the secret name gone and P1 in its place; the sidecar's session is the tab
//           ID; its `result` covers exactly the human and AI slots, the local slot's outcome is
//           won/lost/none, counts are non-negative, and it equals what the engine reported.
//        4. the STORED replay is played back by replay-determinism-test.mjs (playback mode, its
//           cache built from the stored bytes and this wasm's hash): 0 CRC mismatches over >= 2
//           real comparisons, and its spy on window.gxMatchResult is never called.
//   B. A static site built WITHOUT DATASET_RELAY_URL: boots to the menu, has no notice and no
//      window.gxDataset or window.gxMatchResult, and makes no request to any other origin (and the relay sees nothing).
//
// Sabotage is built in: the leak oracle must find the secret in the ENGINE's original replay, and
// the zero-request oracle runs alongside the phase that does upload (so it demonstrably sees them).
// Needs: CAPGPU=1, build/wasm-engine-release, the asset bundle (build/wasm-engine/GeneralsMD/assets.*)
// and the extracted .wnd layouts (scripts/ci.sh extracts them).
// Usage: CAPGPU=1 node web-runtime/dataset-e2e-test.mjs
//   env: SITE_PORT (8241) RELAY_PORT (8242) PLAYBACK_PORT (8243) MATCH1_SECONDS (25) MATCH2_SECONDS (75)
//        OUT (/tmp/gx-dataset-e2e) GX_BUILD_DIR (build/wasm-engine-release)
import { spawnSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync, realpathSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import vm from 'node:vm';
import { chromium } from 'playwright';
import { parseWnd, toCanvas } from '../scripts/wnd-coords.mjs';
import { clickAt, waitFrames } from '../scripts/cdp-input.mjs';
import { startLocalRelay } from '../relay/local-relay.mjs';
import { parseReplay, parseGameOptions } from './dataset/lib.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const num = (k, d) => (process.env[k] ? Number(process.env[k]) : d);
const SITE_PORT = num('SITE_PORT', 8241), RELAY_PORT = num('RELAY_PORT', 8242), PLAYBACK_PORT = num('PLAYBACK_PORT', 8243);
const MATCH1 = num('MATCH1_SECONDS', 25), MATCH2 = num('MATCH2_SECONDS', 75);
const BUILD = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
const OUT = process.env.OUT || '/tmp/gx-dataset-e2e';
const BOOT_MS = 240000, LOAD_MS = 180000, EXIT_MS = 120000, MENU_MS = 20000;
const SECRET = 'Zorblax Quux';
const ORIGIN = `http://127.0.0.1:${SITE_PORT}`;
mkdirSync(OUT, { recursive: true });

if (!process.env.CAPGPU && !process.env.GX_ALLOW_SWIFTSHADER) { console.error('dataset-e2e-test.mjs: needs CAPGPU=1 (real GPU)'); process.exit(2); }
const WND = join(repo, 'build', 'asset-work', 'wnd-all', 'Window', 'Menus');
for (const f of ['MainMenu.wnd', 'SkirmishGameOptionsMenu.wnd', 'QuitMenu.wnd', 'QuitMessageBox.wnd', 'ScoreScreen.wnd'])
  if (!existsSync(join(WND, f))) { console.error(`missing ${join(WND, f)} -- extract the layouts first (ci.sh does)`); process.exit(2); }
const wasmPath = join(repo, BUILD, 'GeneralsMD', 'GeneralsXZH.wasm');
if (!existsSync(wasmPath)) { console.error(`no engine build at ${BUILD}`); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(0).padStart(5)}s`;
const log = (s) => console.log(`${ts()}  ${s}`);
let checks = 0; const failures = [];
const check = (ok, msg, extra) => { checks++; console.log(`${ts()}   ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`); if (!ok) failures.push(msg); return ok; };
class Fatal extends Error {}

// ---- layouts (the soak test's click targets, incl. the runtime-placed YES) ----
const L = { main: parseWnd(join(WND, 'MainMenu.wnd')), skirmish: parseWnd(join(WND, 'SkirmishGameOptionsMenu.wnd')),
  quit: parseWnd(join(WND, 'QuitMenu.wnd')), qbox: parseWnd(join(WND, 'QuitMessageBox.wnd')), score: parseWnd(join(WND, 'ScoreScreen.wnd')) };
{ const okb = L.qbox.get('ButtonOk'), yes = L.qbox.get('ButtonYes'); L.qbox.set('ButtonYesPlaced', { ...yes, x: okb.x, y: okb.y }); }

// ---- relay + the two static builds ----
const relay = await startLocalRelay({ port: RELAY_PORT, origins: [ORIGIN], dir: join(OUT, 'r2') });
log(`relay (the real Worker under Node) on ${relay.url}`);
function buildSite(dir, relayUrl) {
  const r = spawnSync('node', ['scripts/build-static.mjs'], { cwd: repo, encoding: 'utf8',
    env: { ...process.env, GX_BUILD_DIR: BUILD, DIST_DIR: dir, DATASET_RELAY_URL: relayUrl, BYO: '', SKIRMISH_ONLY: '' } });
  if (r.status !== 0) throw new Error(`build-static failed:\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}
const SITE_ON = join(OUT, 'site-on'), SITE_OFF = join(OUT, 'site-off');
check(/COMPILED IN/.test(buildSite(SITE_ON, relay.url)), 'built the site WITH DATASET_RELAY_URL');
check(/not compiled in/.test(buildSite(SITE_OFF, '')), 'built the site WITHOUT it');

// ---- a static host (with the isolation headers a configured host sends) ----
let siteRoot = SITE_ON;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.data': 'application/octet-stream', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const site = createServer((q, s) => {
  let p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = join(siteRoot, p);
  if (!f.startsWith(siteRoot) || !existsSync(f) || statSync(f).isDirectory()) { s.writeHead(404).end(); return; }
  const real = realpathSync(f), size = statSync(real).size;
  s.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream', 'Content-Length': size,
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store' });
  createReadStream(real).pipe(s);
});
await new Promise((r) => site.listen(SITE_PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true, executablePath: existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined,
  args: ['--use-gl=angle', `--use-angle=${process.env.GX_ANGLE || 'gl'}`, '--ignore-gpu-blocklist', '--enable-gpu', '--no-sandbox', '--disable-dev-shm-usage'] });

// One booted page with the soak test's telemetry + menu machinery.
async function bootPage(label, { seedName = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const reqs = [];
  ctx.on('request', (r) => reqs.push({ url: r.url(), method: r.method(), at: Date.now() }));
  await ctx.addInitScript(() => { try { localStorage.setItem('gx-gl-hint-dismissed', '1'); } catch (e) {} });
  await ctx.addInitScript((name) => {
    let mod;
    Object.defineProperty(window, 'Module', { configurable: true, enumerable: true, get() { return mod; }, set(v) {
      mod = v;
      if (!v || typeof v !== 'object' || v.__gxE2E) return;
      v.__gxE2E = true;
      const o = v.printErr;
      v.printErr = function (t) { if (/Shell::doPush\(\) called with layoutFile/.test(t)) console.log('[gxshell] ' + t); if (o) o(t); };
      if (!name || !Array.isArray(v.arguments)) return;
      // Seed the player name into /gxuser/Skirmish.ini after the IDBFS mount, before main() reads it.
      // Encoding: the engine's quoted-printable over UTF-16LE (see player-name-default-test.mjs).
      const qp = (s) => [...s].map((ch) => { const cu = ch.charCodeAt(0); return [cu & 0xff, cu >> 8].map((b) => (/[0-9A-Za-z]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : '_' + b.toString(16).toUpperCase().padStart(2, '0'))).join(''); }).join('');
      v.preRun = v.preRun || [];
      v.preRun.push(function () {
        v.addRunDependency('gx-e2e-seed');
        (function poll() {
          if (window.gxUserDataState === 'pending') { setTimeout(poll, 50); return; }
          try { v.FS.writeFile('/gxuser/Skirmish.ini', 'UserName = ' + qp(name) + '\n'); console.log('[gxe2e] seeded the player name'); }
          catch (e) { console.log('[gxe2e] seed FAILED ' + e.message); }
          v.removeRunDependency('gx-e2e-seed');
        })();
      });
    } });
  }, seedName);
  const page = await ctx.newPage();
  const gauges = new Map(), gaugeSeq = new Map(), frameLog = [], pushes = [], aborts = [], lines = [];
  page.on('console', (m) => {
    const t = m.text();
    if (t.startsWith('[gxotel] ')) {
      let r; try { r = JSON.parse(t.slice(9)); } catch { return; }
      if (r.k === 'gauge') { gauges.set(r.n, r.v); gaugeSeq.set(r.n, (gaugeSeq.get(r.n) || 0) + 1); if (r.n === 'logic.frame') frameLog.push(r.v); }
      return;
    }
    if (t.startsWith('[gxshell] ')) { const m2 = t.match(/layoutFile='([^']+)'/); pushes.push(m2 ? m2[1] : t); return; }
    if (/^\[gx(dataset|e2e)\]/.test(t)) { lines.push(t); log(`  page: ${t}`); }
    if (/abort\(|RuntimeError|out of memory/i.test(t)) aborts.push(t.slice(0, 200));
  });
  page.on('pageerror', (e) => aborts.push('pageerror: ' + e.message));
  const guard = () => { if (aborts.length) throw new Fatal(`${label}: crash: ${aborts[0]}`); };
  async function until(what, pred, ms) {
    const dl = Date.now() + ms;
    while (Date.now() < dl) { guard(); if (await pred()) return; await sleep(250); }
    const p = join(OUT, `${label}-timeout.png`); await page.screenshot({ path: p }).catch(() => {});
    throw new Fatal(`${label}: ${what} did not happen within ${ms / 1000} s (screenshot ${p})`);
  }
  const gaugeBecomes = (what, name, pred, ms = MENU_MS) => { const s0 = gaugeSeq.get(name) || 0; return until(`${what} (${name})`, () => (gaugeSeq.get(name) || 0) > s0 && pred(gauges.get(name)), ms); };
  const rewindSince = (from) => { for (let i = Math.max(from, 1); i < frameLog.length; i++) if (frameLog[i] < frameLog[i - 1]) return i; return -1; };
  const cdp = await ctx.newCDPSession(page);
  const send = (m, p) => cdp.send(m, p);
  let box, bw, bh, away;
  async function geometry() {
    const g = await page.evaluate(() => { const cv = document.getElementById('canvas'); return { bw: cv.width, bh: cv.height }; });
    bw = g.bw; bh = g.bh; box = await page.locator('#canvas').boundingBox();
    away = [Math.round(box.x + box.width * 0.25), Math.round(box.y + box.height * 0.5)];
  }
  const at = (layout, name) => { const g = L[layout].get(name); const c = toCanvas({ x: g.x + g.w / 2, y: g.y + g.h / 2, resW: g.resW, resH: g.resH }, bw, bh);
    return { x: Math.round(box.x + c.x * box.width / bw), y: Math.round(box.y + c.y * box.height / bh) }; };
  const click = async (p) => { guard(); await clickAt(send, undefined, p.x, p.y, { approachFrom: away }); };
  const esc = async () => { for (const type of ['keyDown', 'keyUp']) { await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }); await waitFrames(send, undefined, 3, 300); } };
  const motion = async () => { for (let i = 0; i < 10; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(box.x + 8 + i * 20), y: Math.round(box.y + box.height - 60) }); await sleep(40); } };

  log(`[${label}] booting ${ORIGIN}/GeneralsMD/`);
  await page.goto(`${ORIGIN}/GeneralsMD/`, { waitUntil: 'load', timeout: 60000 });
  await until('boot: canvas sized', async () => { const g = await page.evaluate(() => { const cv = document.getElementById('canvas'); return cv ? cv.height : 0; }).catch(() => 0); return g === 800; }, BOOT_MS);
  await until('boot: shell world ticking', () => frameLog.length > 60, BOOT_MS);
  await until('boot: MainMenu.wnd pushed', () => pushes.some((p) => /MainMenu\.wnd/.test(p)), BOOT_MS);
  await sleep(8000);
  await geometry();
  log(`[${label}] at the main menu (backing ${bw}x${bh})`);

  async function playMatch(seconds) {
    await geometry(); await motion(); await sleep(800);
    const pm = pushes.length;
    await click(at('main', 'ButtonSinglePlayer')); await sleep(1500);
    await click(at('main', 'ButtonSkirmish'));
    await until('SKIRMISH -> setup pushed', () => pushes.slice(pm).some((p) => /SkirmishGameOptionsMenu\.wnd/.test(p)), MENU_MS);
    await sleep(2500);
    const fm = frameLog.length;
    await click(at('skirmish', 'ButtonStart'));
    await until('START -> match world', () => { const i = rewindSince(fm); return i >= 0 && frameLog.length - i > 60; }, LOAD_MS);
    const start = frameLog[rewindSince(fm)];
    log(`[${label}] match started (logic.frame ${start}); playing ${seconds} s`);
    await sleep(4000); await geometry();
    const until2 = Date.now() + seconds * 1000;
    while (Date.now() < until2) { guard(); await sleep(1000); }
    const frames = frameLog[frameLog.length - 1] - start;
    await page.screenshot({ path: join(OUT, `${label}-match.png`) }).catch(() => {});
    await esc();
    await gaugeBecomes('ESC -> quit menu', 'gui.quit_menu_visible', (v) => v === 1);
    await click(at('quit', 'ButtonExit'));
    await gaugeBecomes('EXIT -> confirmation', 'gui.modal', (v) => v === 1);
    const pe = pushes.length;
    await click(at('qbox', 'ButtonYesPlaced'));
    await until('YES -> ScoreScreen.wnd pushed', () => pushes.slice(pe).some((p) => /ScoreScreen\.wnd/.test(p)), EXIT_MS);
    log(`[${label}] match ended after ~${frames} logic frames (score screen up)`);
    return frames;
  }
  async function backToMenu() {
    await sleep(3000); await geometry();
    const fs = frameLog.length;
    await click(at('score', 'ButtonOk'));
    await until('score EXIT -> shell map', () => { const i = rewindSince(fs); return i >= 0 && frameLog.length - i > 60; }, EXIT_MS);
    await sleep(2000);
    await click(at('skirmish', 'ButtonBack'));
    await sleep(4000);
  }
  return { ctx, page, reqs, lines, playMatch, backToMenu, close: () => ctx.close() };
}
const foreign = (reqs, since = 0) => reqs.filter((r) => r.at >= since && !r.url.startsWith(ORIGIN + '/') && !/^(data|blob):/.test(r.url));

let exitCode = 0;
try {
  // ===================================================================== A. dataset build
  siteRoot = SITE_ON;
  const A = await bootPage('A', { seedName: SECRET });
  check(A.lines.some((l) => /seeded the player name/.test(l)), 'player name seeded into Skirmish.ini before main()');
  const st0 = await A.page.evaluate(() => window.gxDataset && window.gxDataset.state());
  const TAB = st0 && st0.tab;
  check(!!st0 && /^[0-9a-f]{32}$/.test(TAB) && st0.streams.replays.active && st0.streams.result.active,
    'dataset build: window.gxDataset present, collection on by default (replays + result active), a 32-hex tab ID', JSON.stringify(st0));
  check(await A.page.evaluate(() => typeof window.gxMatchResult === 'function'), 'dataset build: window.gxMatchResult defined for the engine');
  check(await A.page.isVisible('#gxdatanotice'), 'the notice bar is shown');
  await A.page.click('#gxdataclose');                     // out of the way of the game's buttons
  // Spy on the engine's call (RecorderClass::stopRecording looks the global up at call time).
  await A.page.evaluate(() => { const o = window.gxMatchResult; window.__gxMR = []; window.gxMatchResult = function (j) { window.__gxMR.push(String(j)); return o.apply(this, arguments); }; });
  const mrCalls = () => A.page.evaluate(() => window.__gxMR.slice());
  const replayPosts = (since) => relay.log.filter((e) => e.at >= since && e.path === '/v1/replay');

  // ---- 1. snapshots (watchdog stream) ----
  const tSnap = Date.now();
  const snaps = await A.page.evaluate(() => [1, 2, 3, 4].map((i) => window.gxDataset.snapshot({ verdict: 'e2e', n: i })));
  check(JSON.stringify(snaps) === '[true,true,true,false]', 'snapshot(): 3 accepted, 4th rate-limited', JSON.stringify(snaps));

  // ---- 2. replays unticked: a finished match is not sent ----
  await A.page.click('#gxaboutbtn');
  await A.page.click('#gxdata-replays');
  check(!(await A.page.evaluate(() => window.gxDataset.state().streams.replays.active)), 'About panel: "Match replays" unticked');
  await A.page.click('#gxaboutclose');
  const tOff = Date.now();
  const f1 = await A.playMatch(MATCH1);
  await sleep(10000);   // well past the 5 s poll and any retry
  const st1 = await A.page.evaluate(() => window.gxDataset.state());
  check(st1.stats.replaysSeen === 1 && st1.stats.skipped === 1, 'replays off: the page saw the finished match and skipped it', JSON.stringify(st1.stats));
  check(replayPosts(tOff).length === 0, `replays off: the relay received no replay upload (match of ~${f1} frames)`, JSON.stringify(replayPosts(tOff)));
  check((await mrCalls()).length === 1, 'sabotage/oracle: the engine DID call gxMatchResult at that match end (the spy sees calls)', JSON.stringify(await mrCalls()));
  await A.backToMenu();
  await A.page.click('#gxaboutbtn');
  await A.page.click('#gxdata-replays');
  check(await A.page.evaluate(() => window.gxDataset.state().streams.replays.active), 'About panel: "Match replays" ticked again');
  await A.page.click('#gxaboutclose');

  // ---- 3. the real match ----
  const tOn = Date.now();
  const f2 = await A.playMatch(MATCH2);
  const dl = Date.now() + 30000;
  while (Date.now() < dl && !replayPosts(tOn).some((e) => e.status === 201)) await sleep(500);
  await sleep(3000);
  // The engine's own replay, still in MEMFS until the next match overwrites it.
  const origB64 = await A.page.evaluate(() => { const b = Module.FS.readFile('/gxuser/Replays/00000000.rep'); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); });
  const orig = Buffer.from(origB64, 'base64');
  const posts = relay.log.filter((e) => e.at >= tSnap);
  const rp = replayPosts(tOn), sp = posts.filter((e) => e.path === '/v1/snapshot');
  check(rp.length === 1 && rp[0].status === 201, `exactly one replay upload after the ~${f2}-frame match, stored`, JSON.stringify(rp));
  check(sp.length === 3 && sp.every((e) => e.status === 201), 'exactly 3 snapshot uploads, stored', JSON.stringify(sp));
  check(posts.every((e) => !e.referer && !e.cookie), 'no Referer, no cookies on any upload');
  const keys = relay.r2.keys();
  const reps = keys.filter((k) => k.startsWith('v1/replays/') && k.endsWith('.rep.gz')), jsons = keys.filter((k) => k.startsWith('v1/replays/') && k.endsWith('.json'));
  check(reps.length === 1 && jsons.length === 1, 'R2 holds exactly one replay object + one sidecar', JSON.stringify(keys));
  check(keys.filter((k) => k.startsWith('v1/snapshots/')).length === 3, 'R2 holds exactly 3 snapshots');
  const stored = gunzipSync(Buffer.from(await (await relay.r2.get(reps[0])).arrayBuffer()));
  writeFileSync(join(OUT, 'stored.rep'), stored);
  const side = JSON.parse(await (await relay.r2.get(jsons[0])).text());
  const secretIn = (b) => b.includes(Buffer.from(SECRET, 'latin1'));
  check(secretIn(orig), `sabotage/oracle: the ENGINE's replay holds the player name "${SECRET}"`, parseReplay(orig).header.gameOptions);
  check(!secretIn(stored), 'the stored replay does not');
  const so = parseGameOptions(parseReplay(stored).header.gameOptions);
  check(so.slots && so.slots[0].startsWith('HP1,'), 'slot 0 is named P1 in the stored replay', JSON.stringify(so.slots));
  const vctx = {}; vm.createContext(vctx); vm.runInContext(readFileSync(join(repo, 'web', 'dataset-replay.js'), 'utf8'), vctx);
  check(Buffer.from(vctx.GXDatasetReplay.anonymise(new Uint8Array(orig)).bytes).equals(stored), 'stored replay = the anonymiser applied to the engine\'s file, byte for byte');
  check(side.session === TAB && side.frames === parseReplay(orig).header.frameCount && side.humans === 1 && reps[0].includes(`/${TAB}/`),
    'sidecar: session (the tab ID), frames, humans; key under the tab ID', JSON.stringify(side).slice(0, 400));
  check(!JSON.stringify(side).includes(SECRET.split(' ')[0]), 'sidecar holds no name');

  // ---- 3b. the match result the engine reported ----
  const calls = await mrCalls();
  check(calls.length === 2, 'the engine called gxMatchResult once per match end (2 so far)', JSON.stringify(calls));
  let engineResult = null; try { engineResult = JSON.parse(calls[calls.length - 1]); } catch (e) {}
  log(`  engine result: ${calls[calls.length - 1]}`);
  const playing = (so.slots || []).map((x, i) => (/^[HC]/.test(x) ? i : -1)).filter((i) => i >= 0);
  const res = side.result;
  const resSlots = res && Array.isArray(res.slots) ? res.slots.map((e) => e.slot).sort((a, b) => a - b) : [];
  check(!!res && JSON.stringify(resSlots) === JSON.stringify(playing) && playing.length >= 2,
    `sidecar result covers exactly the human and AI slots (${JSON.stringify(playing)})`, JSON.stringify(res));
  const local = res && res.slots.find((e) => e.slot === side.localSlot);
  check(!!local && ['won', 'lost', 'none'].includes(local.outcome), `the local slot's outcome is won, lost or none (${local && local.outcome})`, JSON.stringify(local));
  const COUNTS = ['unitsBuilt', 'unitsLost', 'unitsDestroyed', 'buildingsBuilt', 'buildingsLost', 'buildingsDestroyed', 'moneyEarned', 'moneySpent'];
  check(!!res && res.slots.every((e) => COUNTS.every((k) => Number.isInteger(e[k]) && e[k] >= 0)), 'every count is a non-negative integer', JSON.stringify(res));
  check(!!res && JSON.stringify(res) === JSON.stringify(engineResult), 'the stored result is exactly what the engine reported', JSON.stringify([res, engineResult]));
  await A.close();

  // ---- 4. the stored replay plays back ----
  const cacheFile = join(OUT, 'playback-cache.json');
  writeFileSync(cacheFile, JSON.stringify({ capturedAt: new Date().toISOString(), replayB64: stored.toString('base64'), replayBytesLength: stored.length,
    buildFingerprint: { path: wasmPath, size: statSync(wasmPath).size, sha256: createHash('sha256').update(readFileSync(wasmPath)).digest('hex') } }));
  log('playing the STORED (anonymised) replay back with replay-determinism-test.mjs playback');
  const pb = await new Promise((res) => {
    const c = spawn('node', ['web-runtime/replay-determinism-test.mjs', 'playback'], { cwd: repo,
      env: { ...process.env, CACHE_FILE: cacheFile, PLAYBACK_PORT: String(PLAYBACK_PORT), GX_BUILD_DIR: BUILD } });
    let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    c.on('exit', (code) => res({ code, out }));
  });
  writeFileSync(join(OUT, 'playback.log'), pb.out);
  const m = pb.out.match(/PASS: 0 mismatches over (\d+) logic frames, (\d+) real CRC comparisons/);
  check(pb.code === 0 && !!m && Number(m[2]) >= 2, `the stored replay plays back with 0 CRC mismatches${m ? ` (${m[2]} comparisons over ${m[1]} logic frames)` : ''}`,
    pb.out.split('\n').filter((l) => /FAIL|PASS|mismatch/.test(l)).slice(-5).join(' | '));
  const mr = pb.out.match(/\[playback\] gxMatchResult calls: (\d+)/);
  check(!!mr && Number(mr[1]) === 0, 'playback of that replay (spy on window.gxMatchResult): the engine never calls it', mr ? mr[0] : 'no spy line in the playback output');

  // ===================================================================== B. no-dataset build
  siteRoot = SITE_OFF;
  const tB = Date.now();
  const B = await bootPage('B');
  const b = await B.page.evaluate(() => ({ api: typeof window.gxDataset, mr: typeof window.gxMatchResult, toggle: !!document.getElementById('gxdatasetrow') || !!document.getElementById('gxdatanotice'),
    scripts: [...document.scripts].filter((s) => /dataset/.test(s.src)).length, flush: (typeof window.gxFlushUserData === 'function' && (window.gxFlushUserData(), true)) }));
  await sleep(15000);
  check(b.api === 'undefined' && b.mr === 'undefined' && !b.toggle && b.scripts === 0, 'no-dataset build: no window.gxDataset, no gxMatchResult, no notice or About row, no dataset script', JSON.stringify(b));
  check(foreign(B.reqs, 0).length === 0, 'no-dataset build: 0 requests to any other origin from boot to menu + 15 s', JSON.stringify(foreign(B.reqs).slice(0, 3)));
  check(relay.log.filter((e) => e.at >= tB).length === 0, 'no-dataset build: the relay saw nothing');
  await B.close();
} catch (e) {
  check(false, `run aborted: ${e.message}`);
}
await browser.close().catch(() => {}); await relay.close(); site.close();
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: dataset end to end -- ${checks - failures.length}/${checks} checks passed (artefacts in ${OUT})`);
if (failures.length) { for (const f of failures) console.log(`  - ${f}`); exitCode = 1; }
process.exit(exitCode);
