// SPDX-License-Identifier: GPL-3.0-or-later
// Verify the bring-your-own-assets OPFS -> MEMFS mount (web/byo-assets.js).
//
// BYO ships no game data: the player picks their Zero Hour folder once, it is copied into
// OPFS, and on every later boot Module.preRun copies OPFS back into the emscripten FS. That
// second half is the part that runs on every launch, and it could NEVER have worked before
// -sEXPORTED_RUNTIME_METHODS=FS was added -- `Module.FS.writeFile` aborted with
// "'FS' was not exported". This test covers it.
//
// The folder picker itself needs a real user gesture and a real install, so it is not
// automated. Instead we write a synthetic asset set straight into OPFS (exactly the shape
// ingestFromFolder leaves behind, marker file included) and assert the mount copies it into
// the engine's filesystem. The engine will not get far without real .big archives -- that is
// fine and expected; the mount happens in preRun, before any of that matters.
//
// WHY `?opfs=0` IS ON EVERY NAVIGATION HERE -- DO NOT DELETE IT.
// Commit 2fbbfb0 made on-demand OPFS reads the DEFAULT. Under that default the archives are
// deliberately NOT copied: they are handed to the I/O worker and a ZERO-BYTE PLACEHOLDER is
// written into MEMFS in their place, because the engine discovers archives by globbing the
// filesystem and would never open one that is not listed there. So a contents assertion on an
// archive can only ever fail on the default path -- which is exactly what happened: this gate
// went red the moment that commit landed, and nothing noticed, because the test was not in
// scripts/ci.sh. (It is now, in the heavy path, next to byo-packaging-test and byo-boot-test.)
//
// The copy path this test was written for still exists and still matters: it is the fallback
// every non-cross-origin-isolated browser gets, and the one every internal OPFS failure lands
// on. `?opfs=0` selects it explicitly. Pass 3 at the bottom then covers the default path with
// the assertion that actually fits it -- placeholder, not contents -- so the two paths are
// distinguished rather than conflated.
//
// Requires a BYO build:  BYO=1 node scripts/build-static.mjs
// Usage:                 node web-runtime/byo-mount-test.mjs
import { createServer } from 'node:http';
import { createReadStream, statSync, existsSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Resolved from this file, not hardcoded: the default used to be an absolute path from the
// machine this test was written on, so the gate could only ever find a dist there. ci.sh runs
// it with no DIST set, so on every other checkout it exited 1 before launching a browser --
// the same "an ungated test is a test that rots" failure the ci.sh comment above it describes.
// byo-boot-test and byo-packaging-test already resolve it this way; match them.
const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.env.DIST || join(repo, 'dist', 'GeneralsMD');
const PORT = Number(process.env.PORT || 8137);
const MARKER = '.gx-complete';

if (!existsSync(join(DIST, 'byo-assets.js'))) {
  console.error(`FAIL: no BYO build at ${DIST}\n      run: BYO=1 node scripts/build-static.mjs`);
  process.exit(1);
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };
// Serve COOP/COEP directly rather than relying on the COI service worker: the worker needs a
// reload cycle to take effect, which would race the OPFS setup below.
const srv = createServer((q, s) => {
  const p = q.url.split('?')[0];
  const f = join(DIST, p === '/' ? 'index.html' : p);
  s.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  s.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  let st; try { st = statSync(f); } catch { s.writeHead(404).end(); return; }
  s.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream', 'Content-Length': st.size });
  createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));
process.on('exit', () => { try { srv.close(); } catch {} });

const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
let browser;
for (const opts of [{}, { channel: 'chrome' }, { executablePath: '/usr/bin/google-chrome' }]) {
  try { browser = await chromium.launch({ headless: true, args, ...opts }); break; } catch {}
}
if (!browser) { console.error('FAIL: could not launch Chrome'); process.exit(1); }

const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
const page = await ctx.newPage();
page.on('console', m => { const t = m.text(); if (/byo|gxuser|FS/i.test(t)) console.log(`  [page] ${t}`); });

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const COPY_URL = `http://127.0.0.1:${PORT}/?opfs=0`;   // in-memory mount (see header)
const DEFAULT_URL = `http://127.0.0.1:${PORT}/`;       // on-demand OPFS reads

// Pass 1: land on the origin so OPFS is reachable. With no assets stored, byo-assets.js parks
// on the folder picker and never removes its run dependency, so the engine stays put.
console.log(`serving ${DIST} on ${COPY_URL}`);
await page.goto(COPY_URL, { waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(2000);

const FILES = { 'INIZH.big': 'fake-ini', 'MapsZH.big': 'fake-maps', 'Data/Scripts/probe.txt': 'fake-script',
  'Data/English/Movies/EA_LOGO.bik': 'fake-movie' };

const seeded = await page.evaluate(async ({ files, marker }) => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('gx-assets', { create: true });
  async function put(rel, text) {
    const parts = rel.split('/');
    let d = dir;
    for (let i = 0; i < parts.length - 1; i++) d = await d.getDirectoryHandle(parts[i], { create: true });
    const fh = await d.getFileHandle(parts[parts.length - 1], { create: true });
    const w = await fh.createWritable(); await w.write(new Blob([text])); await w.close();
  }
  for (const [rel, text] of Object.entries(files)) await put(rel, text);
  await put(marker, String(1));   // completion marker: makes hasAssets() succeed
  return Object.keys(files).length;
}, { files: FILES, marker: MARKER }).catch(e => 'threw: ' + e.message);

if (typeof seeded !== 'number') { console.error(`FAIL: could not seed OPFS: ${seeded}`); await browser.close(); process.exit(1); }
console.log(`seeded ${seeded} synthetic assets + ${MARKER} into OPFS`);

// Pass 2: reload (which keeps ?opfs=0). The install now verifies, so preRun takes the mountToFS
// path and, with on-demand reads opted out, copies every archive into MEMFS.
console.log('reloading — preRun should now copy OPFS into the engine FS');
await page.reload({ waitUntil: 'load', timeout: 30000 });

// Poll: the mount is async inside preRun, and the engine may abort afterwards on the fake
// archives. Reading FS stays valid either way.
let found = null;
for (let t = 0; t < 60000 && !found; t += 1000) {
  await page.waitForTimeout(1000);
  found = await page.evaluate(({ files }) => {
    const FS = window.Module && window.Module.FS;
    if (!FS) return null;
    try {
      const out = {};
      for (const rel of Object.keys(files)) {
        try { out[rel] = new TextDecoder().decode(FS.readFile('/' + rel)); }
        catch (e) { out[rel] = null; }
      }
      return Object.values(out).some(v => v !== null) ? out : null;
    } catch (e) { return null; }
  }, { files: FILES }).catch(() => null);
}

console.log('\nOPFS -> engine FS mount');
if (!found) {
  check(false, 'no seeded asset appeared in the engine filesystem');
} else {
  for (const [rel, want] of Object.entries(FILES))
    check(found[rel] === want, `${rel} mounted with the right contents`);
}

// Pass 3: the DEFAULT path, same seeded data, no query string. This is the other half of the
// distinction the header describes, and it is what stops a future change from making the
// ?opfs=0 flag above look pointless: under the default, an ARCHIVE must be a zero-byte
// placeholder (it is served from OPFS on demand) while a LOOSE file must still hold its real
// bytes (only archives are handed to the worker). Asserting both is what makes "the archive has
// no contents" a deliberate design fact rather than a broken mount.
console.log('\nreloading WITHOUT ?opfs=0 — the default on-demand path');
await page.goto(DEFAULT_URL, { waitUntil: 'load', timeout: 30000 });

let onDemand = null;
for (let t = 0; t < 60000 && !onDemand; t += 1000) {
  await page.waitForTimeout(1000);
  onDemand = await page.evaluate(() => {
    const FS = window.Module && window.Module.FS;
    if (!FS || !window.__gxOpfs) return null;
    const read = (p) => { try { return FS.readFile('/' + p); } catch (e) { return null; } };
    const big = read('INIZH.big'), loose = read('Data/Scripts/probe.txt');
    if (!big || !loose) return null;
    const movie = read('Data/English/Movies/EA_LOGO.bik');
    return { on: window.__gxOpfs.on, reason: window.__gxOpfs.reason || null,
      movieBytes: movie && movie.length, files: window.__gxOpfs.files,
      bigBytes: big.length, loose: new TextDecoder().decode(loose) };
  }).catch(() => null);
}

console.log('\ndefault path (on-demand OPFS reads)');
if (!onDemand) {
  check(false, 'the default path never produced a mounted filesystem to inspect');
} else if (!onDemand.on) {
  // Not a failure of the mount: this box simply cannot do on-demand reads (no cross-origin
  // isolation, no shared memory, ...). Say so with the recorded reason instead of asserting a
  // placeholder that was never going to be written -- and still require the copy to have
  // happened, since that is the fallback's whole job.
  console.log(`  note: on-demand reads unavailable here (${onDemand.reason}) — checking the fallback instead`);
  check(onDemand.bigBytes === 'fake-ini'.length, 'the fallback copied the archive into MEMFS');
} else {
  check(onDemand.bigBytes === 0,
    'under the default, an archive is a ZERO-BYTE placeholder in MEMFS (served from OPFS on demand)');
  check(onDemand.loose === 'fake-script',
    'under the default, a loose non-archive file still holds its real bytes');
  check(onDemand.movieBytes === 0 && onDemand.files.includes('EA_LOGO.bik'),
    'under the default, a movie is a zero-byte placeholder served from OPFS on demand, not a copy in RAM');
}

// Pass 4: a movie the manifest does not list (deselected, or a leftover) is deleted before the mount,
// because the engine plays any intro file it finds. Pass 2 adopted the install, so a manifest exists.
await page.goto(`http://127.0.0.1:${PORT}/__release`, { waitUntil: 'load' });
await page.evaluate(async () => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('gx-assets');
  const fh = await dir.getFileHandle('.gx-manifest.json');
  const man = JSON.parse(await (await fh.getFile()).text());
  man.files = man.files.filter(f => f.group !== 'movies');
  const w = await fh.createWritable(); await w.write(JSON.stringify(man)); await w.close();
});
const strayAfterBoot = async () => {
await page.goto(DEFAULT_URL, { waitUntil: 'load', timeout: 30000 });
let stray = null;
for (let t = 0; t < 60000 && !stray; t += 1000) {
  await page.waitForTimeout(1000);
  stray = await page.evaluate(async () => {
    const FS = window.Module && window.Module.FS;
    if (!FS || !window.__gxOpfs) return null;
    const has = (p) => { try { FS.stat(p); return true; } catch (e) { return false; } };
    if (!has('/Data/Scripts/probe.txt')) return null;
    let d = await (await navigator.storage.getDirectory()).getDirectoryHandle('gx-assets'), stored = true;
    try { for (const p of ['Data', 'English', 'Movies']) d = await d.getDirectoryHandle(p); await d.getFileHandle('EA_LOGO.bik'); }
    catch (e) { stored = false; }
    return { mounted: has('/Data/English/Movies/EA_LOGO.bik'), stored };
  }).catch(() => null);
}
return stray;
};
// Another tab is importing: its files are not in the manifest yet, so they must stay.
const other = await page.context().newPage();
await other.goto(`http://127.0.0.1:${PORT}/__release`, { waitUntil: 'load' });
await other.evaluate(() => new Promise((held) => navigator.locks.request('gx-byo-import', () => { held(); return new Promise(() => {}); })));
const busy = await strayAfterBoot();
await other.close();
const stray = await strayAfterBoot();
console.log('\ndeselected videos');
check(!!busy && busy.stored, `a movie another tab may be importing is left alone (${JSON.stringify(busy)})`);
check(!!stray && !stray.mounted && !stray.stored, `a movie missing from the manifest is removed and not mounted (${JSON.stringify(stray)})`);

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: BYO OPFS mount — ${failures.length} failing check(s)`);
await browser.close();
process.exit(failures.length ? 1 : 0);
