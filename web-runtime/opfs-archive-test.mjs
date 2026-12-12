// SPDX-License-Identifier: GPL-3.0-or-later
// Gate the on-demand OPFS archive path on evidence, not on the game booting.
//
// The load-bearing assertion is opfs.read.count > 0 with opfs.read.bytes in the hundreds of
// MiB. Booting proves nothing here: every failure path in this feature falls back to copying
// the archives into MEMFS, and that path boots too — identically, just fat. Six oracles in this
// project have lied so far, three of them by passing (docs/HARNESS-TRAPS.md §1).
//
// What is asserted, per the design doc §5:
//   1. reads really went through OPFS         — opfs.read.count > 0, bytes > 20 MiB
//   2. the game runs                          — logic.frame advances, zero page exceptions
//   3. the archives hold no bytes in MEMFS    — every /*.big is a zero-byte placeholder
//   4. a second tab still boots               — __gxOpfs.async > 0, the exclusive-lock fallback
//   5. the memory actually dropped            — archive bytes resident in the heap, and Pss
//
// On assertion 5: the metric is how many archive bytes are resident in MEMFS, NOT the size of
// the wasm heap. The engine links -sINITIAL_MEMORY=3.5G with ALLOW_MEMORY_GROWTH=0, so wasm
// memory is one fixed reservation and its byteLength reads 3584 MiB on both paths regardless of
// what is stored — a heap-size delta is structurally incapable of showing this win. What changes
// is how much of that reservation is written to, which is what the OS pages in. The browser-tree
// Pss is reported alongside as the process-level view, the same technique as scripts/mem-peak.mjs.
//
// Assets: needs the player's own archives, so this is a local test, not a CI one. It seeds OPFS
// once from a real game folder (default build/asset-work/shadow-sfxonly, symlinks into the
// retail install; that install is READ-ONLY source data — this only reads it) and keeps them in
// a persistent browser profile under build/, so later runs skip the ~1.5 GB import.
//
// Usage:  BYO=1 node scripts/build-static.mjs && node web-runtime/opfs-archive-test.mjs
//         GX_ASSET_SRC=/path/to/ZeroHour  node web-runtime/opfs-archive-test.mjs
//         GX_RESEED=1 …                   re-import even if the profile already has assets
import { createServer } from 'node:http';
import { createReadStream, statSync, existsSync, realpathSync, readFileSync, readdirSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
const DIST = process.env.DIST || join(repo, 'dist', 'GeneralsMD');
const SRC = process.env.GX_ASSET_SRC || join(repo, 'build', 'asset-work', 'shadow-sfxonly');
const PROFILE = process.env.GX_PROFILE || join(repo, 'build', 'opfs-profile');
const PORT = Number(process.env.PORT || 8153);
const BOOT_MS = Number(process.env.BOOT_MS || 150000);
const MARKER = '.gx-complete';
// Reaching the shell menu reads ~50 MiB through OPFS (measured): INI, the shell map, the menu
// art and fonts — not the whole 1.1 GB, which only a long match would touch. The design doc's
// "hundreds of MiB" assumed a full skirmish; 20 MiB is still far past anything a stray probe
// read could produce, which is what this threshold is for.
const MIN_BYTES = 20 * 1024 * 1024;

if (!existsSync(join(DIST, 'byo-assets.js'))) {
  console.error(`FAIL: no BYO build at ${DIST}\n      run: BYO=1 node scripts/build-static.mjs`);
  process.exit(1);
}
if (!existsSync(join(DIST, 'opfs-io-worker.js'))) {
  console.error(`FAIL: ${DIST} has no opfs-io-worker.js — rebuild the static export`);
  process.exit(1);
}
if (!existsSync(SRC)) {
  console.error(`FAIL: no game folder at ${SRC} — set GX_ASSET_SRC`);
  process.exit(1);
}

// The archives byo-assets.js ingests, in its order. Kept as a literal list rather than "every
// *.big in the folder" so a stray archive in someone's install cannot change what is measured.
const ARCHIVES = ['INIZH.big', 'EnglishZH.big', 'W3DEnglishZH.big', 'WindowZH.big', 'TexturesZH.big',
  'TerrainZH.big', 'AudioZH.big', 'AudioEnglishZH.big', 'MusicZH.big', 'SpeechZH.big',
  'SpeechEnglishZH.big', 'W3DZH.big', 'MapsZH.big', 'Music.big',
  'Textures.big', 'W3D.big', 'Terrain.big', 'maps.big', 'Audio.big',
  'AudioEnglish.big', 'Speech.big', 'SpeechEnglish.big'];

// Locate each archive the way byo-assets.js does: folder root first, then the base-Generals
// subdirs. Missing ones are skipped, exactly as the real ingest skips them.
const SUBDIRS = ['ZH_Generals', 'Generals'];
const found = [];
for (const name of ARCHIVES) {
  for (const d of ['', ...SUBDIRS]) {
    const p = join(SRC, d, name);
    try { const st = statSync(realpathSync(p)); if (st.isFile()) { found.push({ name, path: p, size: st.size }); break; } } catch {}
  }
}
if (found.length < 8) {
  console.error(`FAIL: only ${found.length} archives under ${SRC} — is that a Zero Hour folder?`);
  process.exit(1);
}
const totalBytes = found.reduce((a, f) => a + f.size, 0);
console.log(`${found.length} archives, ${(totalBytes / 1073741824).toFixed(2)} GB, from ${SRC}`);

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.data': 'application/octet-stream' };
const srv = createServer((q, s) => {
  const p = decodeURIComponent(q.url.split('?')[0]);
  // COOP/COEP directly: the COI service worker needs a reload cycle to take effect, which would
  // race the OPFS seeding below (and no SharedArrayBuffer means no feature at all).
  s.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  s.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  // /seed/<name> streams an archive out of the game folder for the one-time OPFS import.
  if (p.startsWith('/seed/')) {
    const hit = found.find((f) => f.name === p.slice(6));
    if (!hit) { s.writeHead(404).end(); return; }
    s.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': hit.size });
    createReadStream(hit.path).pipe(s); return;
  }
  const f = join(DIST, p === '/' ? 'index.html' : p);
  let st; try { st = statSync(f); } catch { s.writeHead(404).end(); return; }
  s.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream', 'Content-Length': st.size });
  createReadStream(f).pipe(s);
});
await new Promise((r) => srv.listen(PORT, '127.0.0.1', r));
process.on('exit', () => { try { srv.close(); } catch {} });
const base = `http://127.0.0.1:${PORT}/`;

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

// A persistent profile keeps OPFS across runs — and, critically, keeps BOTH pages of the
// second-tab case in one storage partition. Separate Playwright contexts are separate
// partitions, so a "second tab" in a fresh context would get its own empty OPFS and acquire the
// sync handle happily, proving nothing about the exclusive lock.
const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
let ctx;
for (const opts of [{}, { channel: 'chrome' }, { executablePath: '/usr/bin/google-chrome' }]) {
  try { ctx = await chromium.launchPersistentContext(PROFILE, { headless: true, args, viewport: { width: 1280, height: 800 }, ...opts }); break; } catch {}
}
if (!ctx) { console.error('FAIL: could not launch Chrome'); process.exit(1); }

// Watch a page: collect telemetry records and real page exceptions.
function watch(page, tag) {
  const state = { records: [], exceptions: [] };
  page.on('pageerror', (e) => { state.exceptions.push(String(e)); });
  page.on('console', (m) => {
    const t = m.text();
    if (t.startsWith('[gxotel] ')) { try { state.records.push(JSON.parse(t.slice(9))); } catch {} }
    else if (process.env.GX_VERBOSE || /\[byo\]|\[opfs\]/.test(t)) console.log(`  [${tag}] ${t}`);
  });
  return state;
}
const sum = (records, name) => records.filter((r) => r.k === 'counter' && r.n === name)
  .reduce((a, r) => a + (r.v || 0), 0);
const gauges = (records, name) => records.filter((r) => r.k === 'gauge' && r.n === name).map((r) => r.v);

// Wait until the engine is up enough to have read archives and stepped the simulation.
async function bootAndSettle(page, url, state) {
  await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  const deadline = Date.now() + BOOT_MS;
  // logic.frame is sampled once per telemetry flush (1 Hz), so three samples means the
  // simulation is genuinely stepping rather than having merely reached main().
  while (Date.now() < deadline) {
    await page.waitForTimeout(2000);
    if (gauges(state.records, 'logic.frame').length >= 3) break;
  }
  return gauges(state.records, 'logic.frame');
}

// How many bytes of archive are resident in MEMFS — i.e. in the wasm heap. This, not the heap's
// own size, is the metric: the engine links with -sINITIAL_MEMORY=3.5G and ALLOW_MEMORY_GROWTH=0
// (see cmake/emscripten.cmake), so wasm memory is a fixed reservation and byteLength is 3584 MiB
// on both paths no matter what is stored in it. What changes is how much of it is written to.
const memfsBytes = (page) => page.evaluate(() => {
  var total = 0;
  try {
    for (const n of window.Module.FS.readdir('/')) {
      if (!/\.big$/i.test(n)) continue;
      try { total += window.Module.FS.stat('/' + n).size; } catch (e) {}
    }
  } catch (e) { return -1; }
  return total;
});

// The live control header: [state, op, idx, offset, length, result, err, epoch]. A blocked engine
// thread stops flushing telemetry, so when a page looks silent this is what says whether it is
// waiting on a reply (state 1, epoch frozen) or never asked at all (state 0, epoch 0).
const headerOf = (page) => page.evaluate(() => {
  if (!window.__gxOpfs || !window.__gxOpfs.addr || !window.Module || !window.Module.HEAPU8) return null;
  return Array.from(new Int32Array(window.Module.HEAPU8.buffer, window.__gxOpfs.addr, 8));
});

// Process-level proportional set size across the browser tree Playwright launched, the same
// technique as scripts/mem-peak.mjs (Pss, not RSS, so shared pages are not double counted).
// Reported for both paths because it is what a phone actually feels; asserted loosely, since
// the two runs share one browser process tree and renderer teardown is not instantaneous.
// Sum Pss across the WHOLE Chrome process tree, not just the processes whose cmdline happens to
// repeat the profile path.
//
// The cmdline-substring version measured 2 of 22 processes and 3% of the memory (42 MiB of
// 1325 MiB, probed 2026-08-07). Chrome does not pass --user-data-dir to its children, and the
// wasm heap — the entire thing this test is about — lives in a RENDERER process. So the check
// "the OPFS path uses less browser memory" was comparing two numbers that excluded the memory
// under test: it reported 81 vs 82 MiB for two runs that differ by roughly 2 GB, and failed on
// 1 MiB of noise. It worked when RESULTS-2026-08-05-opfs-ondemand-reads.md measured 1892 MiB, so
// a Chrome change silently drained the oracle rather than breaking it loudly.
//
// Find the browser process by profile (it is the one that does carry the flag and has no
// --type=), then walk its descendants through /proc PPIDs.
function chromeTreePids() {
  const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
  const all = readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map(Number);
  const kids = new Map();
  for (const pid of all) {
    const stat = read(`/proc/${pid}/stat`);
    // comm (field 2) is parenthesised and may contain spaces, so parse after the LAST ')'.
    const i = stat.lastIndexOf(')');
    if (i < 0) continue;
    const ppid = Number(stat.slice(i + 2).split(' ')[1]);
    if (!Number.isFinite(ppid)) continue;
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  const roots = all.filter((pid) => {
    const cmd = read(`/proc/${pid}/cmdline`);
    return cmd.includes(PROFILE) && !cmd.includes('--type=');
  });
  const seen = new Set(), stack = [...roots];
  while (stack.length) {
    const p = stack.pop();
    if (seen.has(p)) continue;
    seen.add(p);
    for (const k of kids.get(p) || []) stack.push(k);
  }
  return [...seen];
}

function pssMiB() {
  const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
  let kb = 0;
  for (const pid of chromeTreePids()) {
    const m = read(`/proc/${pid}/smaps_rollup`).match(/^Pss:\s+(\d+) kB/m);
    if (m) kb += Number(m[1]);
  }
  return kb / 1024;
}

try {
  // ---- one-time OPFS seeding -----------------------------------------------------------
  const seedPage = await ctx.newPage();
  watch(seedPage, 'seed');
  await seedPage.goto(base, { waitUntil: 'load', timeout: 60000 });
  const already = await seedPage.evaluate(async (marker) => {
    try {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('gx-assets', { create: false });
      await dir.getFileHandle(marker, { create: false });
      return true;
    } catch { return false; }
  }, MARKER);

  if (!already || process.env.GX_RESEED) {
    console.log(`seeding OPFS with ${found.length} archives (one time; ~${(totalBytes / 1073741824).toFixed(1)} GB)…`);
    const t0 = Date.now();
    const seeded = await seedPage.evaluate(async ({ names, marker }) => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('gx-assets', { create: true });
      let bytes = 0;
      for (const name of names) {
        const resp = await fetch('/seed/' + name);
        if (!resp.ok) throw new Error('seed fetch failed: ' + name);
        const fh = await dir.getFileHandle(name, { create: true });
        // Stream straight into OPFS: piping avoids holding a whole archive in JS memory, which
        // for TexturesZH.big alone would be a few hundred MB.
        await resp.body.pipeTo(await fh.createWritable());
        bytes += (await fh.getFile()).size;
      }
      const mh = await dir.getFileHandle(marker, { create: true });
      const w = await mh.createWritable(); await w.write(new Blob([String(Date.now())])); await w.close();
      return bytes;
    }, { names: found.map((f) => f.name), marker: MARKER });
    console.log(`  seeded ${(seeded / 1073741824).toFixed(2)} GB in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    check(seeded === totalBytes, `every seeded byte landed in OPFS (${seeded} of ${totalBytes})`);
  } else {
    console.log('OPFS already holds the archives (GX_RESEED=1 to re-import)');
  }
  await seedPage.close();

  // ---- the RAM path, for the memory comparison ----------------------------------------
  // On-demand OPFS reads are the default now (spec D1), so the old in-RAM path needs the
  // explicit escape hatch to be exercised at all.
  console.log('booting the in-RAM path (?opfs=0)…');
  const ramPage = await ctx.newPage();
  const ramState = watch(ramPage, 'ram');
  const ramFrames = await bootAndSettle(ramPage, base + '?opfs=0', ramState);
  const ramMemfs = await memfsBytes(ramPage);
  const ramPss = pssMiB();
  const ramInMemfs = await ramPage.evaluate(() => {
    try { return window.Module.FS.stat('/INIZH.big').size; } catch (e) { return -1; }
  });
  check(ramFrames.length >= 3, `RAM path runs the simulation (${ramFrames.length} logic.frame samples)`);
  check(ramInMemfs > 0, `RAM path really does hold INIZH.big in MEMFS (${ramInMemfs} bytes) — the thing being removed`);
  check(ramMemfs > 500 * 1048576, `RAM path holds the archives in the heap (${(ramMemfs / 1048576).toFixed(0)} MiB of .big in MEMFS)`);
  console.log(`  RAM path: ${(ramMemfs / 1048576).toFixed(0)} MiB of archives in MEMFS, browser tree Pss ${ramPss.toFixed(0)} MiB`);
  await ramPage.close();

  // ---- the OPFS path -------------------------------------------------------------------
  // No query string: on-demand OPFS reads are the default (spec D1), not the opt-in escape
  // hatch, so this must pass with a plain URL.
  console.log('booting the OPFS path (default, no query string)…');
  const page = await ctx.newPage();
  const state = watch(page, 'opfs');
  const frames = await bootAndSettle(page, base, state);

  const flag = await page.evaluate(() => window.__gxOpfs || null);
  check(!!(flag && flag.on), `the page enabled OPFS reads (${JSON.stringify(flag)})`);

  // 1. THE load-bearing assertion.
  const count = sum(state.records, 'opfs.read.count');
  const bytes = sum(state.records, 'opfs.read.bytes');
  check(count > 0, `reads went through OPFS: opfs.read.count = ${count}`);
  check(bytes > MIN_BYTES, `OPFS served real volume: opfs.read.bytes = ${(bytes / 1048576).toFixed(1)} MiB (> ${MIN_BYTES / 1048576} MiB)`);
  check(sum(state.records, 'opfs.read.timeout') === 0, 'no read timed out');

  // 2. The game runs.
  check(frames.length >= 3, `simulation advances (${frames.length} logic.frame samples, last ${frames[frames.length - 1]})`);
  check(state.exceptions.length === 0, `no page exceptions (${state.exceptions.slice(0, 2).join(' | ')})`);

  // 3. The archives hold no bytes in MEMFS. They are PRESENT as zero-byte placeholders on
  //    purpose — the engine discovers archives by globbing "*.big", so removing the names
  //    entirely means it never opens any archive at all (that is how this first failed).
  const inMemfs = await page.evaluate(() => {
    const out = {};
    for (const n of ['/INIZH.big', '/W3DZH.big', '/TexturesZH.big']) {
      try { out[n] = window.Module.FS.stat(n).size; } catch (e) { out[n] = -1; }
    }
    return out;
  });
  check(Object.values(inMemfs).every((v) => v === 0),
    `archives are zero-byte placeholders, not copies (${JSON.stringify(inMemfs)})`);

  // 5. The memory actually dropped.
  const memfs = await memfsBytes(page);
  const pss = pssMiB();
  const saved = ramMemfs - memfs;
  console.log(`  OPFS path: ${(memfs / 1048576).toFixed(0)} MiB of archives in MEMFS, browser tree Pss ${pss.toFixed(0)} MiB`);
  check(saved > 500 * 1048576,
    `archive bytes in the heap dropped by more than 500 MiB (${(ramMemfs / 1048576).toFixed(0)} -> ${(memfs / 1048576).toFixed(0)} MiB)`);
  check(pss < ramPss, `browser-tree Pss is lower on the OPFS path (${ramPss.toFixed(0)} -> ${pss.toFixed(0)} MiB)`);

  // 4. A second tab, same storage partition: the sync-handle lock is held, async must serve.
  console.log('booting a second tab against the same OPFS…');
  const page2 = await ctx.newPage();
  const state2 = watch(page2, 'tab2');
  // Foreground it. The engine's frame loop runs on the WORKER's requestAnimationFrame
  // (docs/OPEN-ITEMS.md §1b), and a background tab throttles that to a crawl — the first attempt
  // here read nothing and stepped no frames purely because tab 2 was behind tab 1, which reads
  // exactly like a broken async fallback. Tab 1 stays OPEN, because it is what holds the
  // exclusive sync-handle lock this case exists to exercise.
  await page2.bringToFront();
  const frames2 = await bootAndSettle(page2, base, state2);
  const flag2 = await page2.evaluate(() => window.__gxOpfs || null);
  check(!!(flag2 && flag2.on && flag2.async > 0),
    `second tab fell back to async reads (${JSON.stringify(flag2)})`);
  const hdr2a = await headerOf(page2);
  await page2.waitForTimeout(3000);
  const hdr2b = await headerOf(page2);
  check(sum(state2.records, 'opfs.read.count') > 0 && frames2.length >= 3,
    `second tab still reads and runs (${sum(state2.records, 'opfs.read.count')} reads, ` +
    `${frames2.length} frame samples, header ${JSON.stringify(hdr2a)} -> ${JSON.stringify(hdr2b)})`);
} finally {
  await ctx.close();
  srv.close();
}

console.log(`${failures.length ? 'FAIL' : 'PASS'}: opfs-archive-test — ${failures.length} failure(s)`);
process.exit(failures.length ? 1 : 0);
