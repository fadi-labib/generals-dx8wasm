// SPDX-License-Identifier: GPL-3.0-or-later
// Unit test for GXByo.ingest(). Asserts on what landed in OPFS and on the manifest that was
// written -- NOT on "it did not throw". The selection must actually change what is copied;
// otherwise the wizard's whole size promise is decoration.
//
// Usage: node web-runtime/byo-ingest-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8175);
const files = ['byo-groups.js', 'byo-manifest.js', 'byo-assets.js']
  .map(f => readFileSync(join(repo, 'web', f), 'utf8'));

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html>${files.map(f => `<script>${f}</script>`).join('')}`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const r = await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const fake = await root.getDirectoryHandle('fake-install', { create: true });
  const sub = await fake.getDirectoryHandle('ZH_Generals', { create: true });
  async function put(dir, name, bytes) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(new Uint8Array(bytes)); await w.close();
  }
  for (const n of ['INIZH.big', 'EnglishZH.big', 'W3DEnglishZH.big', 'WindowZH.big',
                   'TexturesZH.big', 'TerrainZH.big', 'W3DZH.big', 'MapsZH.big',
                   'SpeechZH.big', 'SpeechEnglishZH.big', 'AudioZH.big'])
    await put(fake, n, 1000);
  for (const n of ['Textures.big', 'W3D.big', 'Terrain.big', 'maps.big'])
    await put(sub, n, 2000);

  // Loose Data/<dir>: kilobytes, copied unconditionally, and NOT part of the archive list --
  // which is what makes the scripts-only repair below a real case rather than a contrived one.
  //
  // Cursors and WaterPlane are here because their ABSENCE is invisible to every other check: the
  // engine falls back to system cursors and to untextured water rather than failing, so a BYO
  // install missing them passed every gate and simply looked wrong to a human. Reported from a
  // real playthrough ("the pointer shapes are not matching the original"), which is precisely the
  // class of defect this project keeps re-learning that headless testing cannot see.
  const dataDir = await fake.getDirectoryHandle('Data', { create: true });
  const scripts = await dataDir.getDirectoryHandle('Scripts', { create: true });
  await put(scripts, 'SkirmishScripts.scb', 500);
  const cursors = await dataDir.getDirectoryHandle('Cursors', { create: true });
  await put(cursors, 'SCCAttack.ani', 300);
  await put(cursors, 'SCCEnter.ani', 320);
  const water = await dataDir.getDirectoryHandle('WaterPlane', { create: true });
  await put(water, 'wave256.tga', 640);
  // Optional: must NOT be imported unless the player chose it (~282 MB in a real install).
  const movies = await dataDir.getDirectoryHandle('Movies', { create: true });
  await put(movies, 'VS_small.bik', 4096);

  const listStored = async () => {
    const dir = await window.GXByo.getAssetDir(true);
    const names = [];
    for await (const e of dir.values()) if (e.kind === 'file') names.push(e.name);
    return names;
  };

  const progress = [];
  const man = await window.GXByo.ingest(fake, {
    selection: { music: false, speech: false },
    skirmishOnly: true,
    only: null,
    onStatus: () => {},
    onProgress: (f) => progress.push(f)
  });

  const stored = await listStored();
  const dir = await window.GXByo.getAssetDir(true);
  const reread = await window.GXByoManifest.read(dir);
  const verdict = await window.GXByoManifest.verify(dir, reread);

  // Repair path: speech was excluded, now import just one of its archives.
  const repaired = await window.GXByo.ingest(fake, {
    selection: { music: false, speech: true },
    skirmishOnly: true,
    only: ['SpeechZH.big'],
    onStatus: () => {}, onProgress: () => {}
  });
  const storedAfter = await listStored();

  // Repair whose damaged entries are ONLY loose Data/Scripts files. `wanted` holds archives, so
  // it filters to empty -- and ingest used to throw "No game files found here" against a folder
  // that is perfectly fine, leaving a full re-import as the only way out. The scripts pass must
  // still run and the manifest must still be written.
  let scriptsOnlyError = null, scriptsOnlyMan = null;
  try {
    scriptsOnlyMan = await window.GXByo.ingest(fake, {
      selection: { music: false, speech: false },
      skirmishOnly: true,
      only: ['SkirmishScripts.scb'],
      onStatus: () => {}, onProgress: () => {}
    });
  } catch (e) { scriptsOnlyError = String(e.message || e); }

  // ...but a genuinely wrong folder still fails loudly, on both paths.
  const bare = await root.getDirectoryHandle('bare-folder', { create: true });
  let wrongFolderError = null, wrongFolderRepairError = null;
  try {
    await window.GXByo.ingest(bare, { selection: {}, onStatus: () => {}, onProgress: () => {} });
  } catch (e) { wrongFolderError = String(e.message || e); }
  try {
    await window.GXByo.ingest(bare, { selection: {}, only: ['INIZH.big'],
      onStatus: () => {}, onProgress: () => {} });
  } catch (e) { wrongFolderRepairError = String(e.message || e); }

  return {
    scriptsOnlyError,
    scriptsOnlyFiles: scriptsOnlyMan ? scriptsOnlyMan.files.map(f => f.path) : [],
    wrongFolderError, wrongFolderRepairError,
    stored, manFiles: man.files.map(f => f.name), manPaths: man.files.map(f => f.path),
    skirmishOnly: man.skirmishOnly, selection: man.selection,
    manifestOnDisk: !!reread, verdictOk: verdict.ok,
    progressMonotonic: progress.every((v, i) => i === 0 || v >= progress[i - 1]),
    progressEnds: progress.length ? progress[progress.length - 1] : -1,
    storedAfter, repairedFiles: repaired.files.map(f => f.name)
  };
});

check(r.stored.includes('INIZH.big'), 'a required archive is written to OPFS');
check(r.stored.includes('Textures.big'), 'a base-game archive from the subfolder is written');
check(!r.stored.includes('SpeechEnglishZH.big'), 'a DESELECTED archive is not written');
check(!r.stored.includes('AudioZH.big'), 'a deselected music archive is not written');
check(!r.manFiles.includes('SpeechEnglishZH.big'), 'the manifest lists only what was imported');
check(r.skirmishOnly === true, 'the manifest records the skirmish-only choice');
check(r.manifestOnDisk, 'the manifest is written to OPFS, not just returned');
check(r.verdictOk, 'the freshly written install verifies clean');
// Loose Data/<dir> content. These three assertions exist because a real playthrough found the
// cursors wrong while every automated gate was green: the engine falls back to system cursors
// rather than failing, so "it booted" proved nothing about them.
check(r.manPaths.includes('Data/Scripts/SkirmishScripts.scb'), 'loose Data/Scripts is imported');
check(r.manPaths.includes('Data/Cursors/SCCAttack.ani') &&
      r.manPaths.includes('Data/Cursors/SCCEnter.ani'),
  'loose Data/Cursors is imported — without it the game silently uses system pointers');
check(r.manPaths.includes('Data/WaterPlane/wave256.tga'),
  'loose Data/WaterPlane is imported');
check(!r.manPaths.some(p => /Data\/Movies\//.test(p)),
  'Data/Movies is NOT imported when the videos were not chosen');
check(!('movies' in r.selection), 'without videos the manifest does not mention them');
check(r.progressMonotonic, 'progress never goes backwards');
check(r.progressEnds === 1, 'progress ends at exactly 1');
check(r.storedAfter.includes('SpeechZH.big'), 'repair imports the requested archive');
check(!r.storedAfter.includes('SpeechEnglishZH.big'), 'repair imports ONLY the requested archive');
check(r.repairedFiles.includes('INIZH.big') && r.repairedFiles.includes('SpeechZH.big'),
  'repair merges into the existing manifest rather than replacing it');
check(r.scriptsOnlyError === null,
  'a repair of ONLY Data/Scripts files does not throw "no game files found" (I4)');
check(r.scriptsOnlyFiles.includes('Data/Scripts/SkirmishScripts.scb'),
  'the scripts-only repair still copies the loose scripts and writes the manifest (I4)');
check(r.scriptsOnlyFiles.includes('INIZH.big'),
  'the scripts-only repair merges into the manifest instead of dropping the archives');
check(/No game files found/.test(r.wrongFolderError || ''),
  'a genuinely wrong folder still fails on a first run');
check(/missing/.test(r.wrongFolderRepairError || '') && /INIZH\.big/.test(r.wrongFolderRepairError || ''),
  'a repair against a folder without the requested archive fails and names the file');

// ---- hardening: checksums, required archives, odd names, empty files, space, packages ----
const h = await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  async function put(dir, name, bytes, fill) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(new Uint8Array(bytes).fill(fill || 0)); await w.close();
  }
  const hex = async (u8) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', u8))]
    .map(b => b.toString(16).padStart(2, '0')).join('');
  const REQ = ['INIZH.big', 'EnglishZH.big', 'W3DEnglishZH.big', 'WindowZH.big',
               'TexturesZH.big', 'TerrainZH.big', 'W3DZH.big', 'MapsZH.big'];
  const sel = { music: false, speech: false };
  const run = async (dir, o) => {
    try { return { man: await window.GXByo.ingest(dir, Object.assign({ selection: sel,
      onStatus: () => {}, onProgress: () => {} }, o || {})) }; }
    catch (e) { return { err: String(e.message || e), code: e.code, missing: e.missing }; }
  };
  const out = {};

  // 1. Every manifest entry carries the SHA-256 of what was written; 3 MB crosses chunk edges.
  await root.removeEntry('gx-assets', { recursive: true }).catch(() => {});
  const good = await root.getDirectoryHandle('h-good', { create: true });
  for (const n of REQ) await put(good, n, n === 'INIZH.big' ? 3 * 1048576 + 17 : 700, n.length);
  const g = await run(good);
  const ini = g.man && g.man.files.find(f => f.name === 'INIZH.big');
  out.shaRecorded = !!ini && ini.sha256 === await hex(new Uint8Array(3 * 1048576 + 17).fill(9));
  out.allHashed = !!g.man && g.man.files.every(f => /^[0-9a-f]{64}$/.test(f.sha256));

  // 2. The deep check: clean, then one byte flipped at the same length, then truncated.
  const dir = await window.GXByo.getAssetDir(true);
  const man = await window.GXByoManifest.read(dir);
  out.deepClean = (await window.GXByoManifest.deepCheck(dir, man)).every(r => r.status === 'ok');
  const fh = await dir.getFileHandle('MapsZH.big');
  let w = await fh.createWritable({ keepExistingData: true }); await w.write({ type: 'write', position: 5, data: new Uint8Array([1]) }); await w.close();
  const fh2 = await dir.getFileHandle('WindowZH.big');
  w = await fh2.createWritable({ keepExistingData: true }); await w.truncate(10); await w.close();
  const deep = await window.GXByoManifest.deepCheck(dir, man);
  out.deepContent = deep.find(r => r.name === 'MapsZH.big').status;
  out.deepSize = deep.find(r => r.name === 'WindowZH.big').status;
  const old = JSON.parse(JSON.stringify(man)); old.files.forEach(f => delete f.sha256);
  out.deepUnhashed = (await window.GXByoManifest.deepCheck(dir, old)).find(r => r.name === 'INIZH.big').status;

  // 3. A required archive missing -> refused before anything is copied, and named.
  const partial = await root.getDirectoryHandle('h-partial', { create: true });
  for (const n of REQ) if (n !== 'MapsZH.big') await put(partial, n, 500);
  const statuses = [];
  const p = await run(partial, { onStatus: (t) => statuses.push(t) });
  out.missingCode = p.code; out.missingList = p.missing;
  out.copiedNothing = !statuses.some(t => /^Copying/.test(t));

  // 4. A zero-byte required archive counts as missing.
  const zero = await root.getDirectoryHandle('h-zero', { create: true });
  for (const n of REQ) await put(zero, n, n === 'W3DZH.big' ? 0 : 500);
  const z = await run(zero);
  out.zeroMissing = z.missing;

  // 5. A German install: the message says English files are needed.
  const de = await root.getDirectoryHandle('h-german', { create: true });
  for (const n of REQ) if (n !== 'EnglishZH.big' && n !== 'W3DEnglishZH.big') await put(de, n, 500);
  await put(de, 'GermanZH.big', 500);
  out.germanErr = (await run(de)).err;
  out.germanScan = (await window.GXByo.scanFolder(de)).missingMessage;

  // 6. Odd case on disk still imports, under the canonical name.
  const odd = await root.getDirectoryHandle('h-case', { create: true });
  for (const n of REQ) await put(odd, n === 'INIZH.big' ? 'inizh.BIG' : n, 500);
  const c = await run(odd);
  out.caseImported = !!c.man && c.man.files.some(f => f.path === 'INIZH.big');
  out.caseScan = (await window.GXByo.scanFolder(odd)).missingRequired;

  // 7. Not enough space -> a clear quota error before copying.
  const realEstimate = navigator.storage.estimate.bind(navigator.storage);
  navigator.storage.estimate = async () => ({ quota: 2000, usage: 0 });
  const q = await run(good);
  navigator.storage.estimate = realEstimate;
  out.quotaCode = q.code; out.quotaErr = q.err;

  // 8. Packages: a truncated one and one missing a required archive are refused up front.
  function tarEntry(name, bytes) {
    const hdr = new Uint8Array(512);
    const put = (s, off) => { for (let i = 0; i < s.length; i++) hdr[off + i] = s.charCodeAt(i); };
    put(name, 0); put('0000644\0', 100); put('0000000\0', 108); put('0000000\0', 116);
    put(bytes.length.toString(8).padStart(11, '0') + '\0', 124); put('00000000000\0', 136);
    put('        ', 148); hdr[156] = 48; put('ustar\0', 257); put('00', 263);
    let sum = 0; for (let i = 0; i < 512; i++) sum += hdr[i];
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    const body = new Uint8Array(Math.ceil(bytes.length / 512) * 512); body.set(bytes);
    return [hdr, body];
  }
  const pkg = async (names, cut) => {
    const parts = [];
    for (const n of names) parts.push(...tarEntry(n, new Uint8Array(900).fill(3)));
    let f = new File([...parts, new Uint8Array(1024)], 'x.gxpkg');
    if (cut) f = new File([f.slice(0, f.size - cut)], 'x.gxpkg');
    try { return { man: await window.GXByo.ingestPackage(f, {}) }; }
    catch (e) { return { err: String(e.message || e), code: e.code, missing: e.missing }; }
  };
  const pkOk = await pkg(REQ.concat(['../evil.big']));
  out.pkgOk = !!pkOk.man && pkOk.man.files.length === 8 && pkOk.man.files.every(f => /^[0-9a-f]{64}$/.test(f.sha256));
  out.pkgNoTraversal = !!pkOk.man && !pkOk.man.files.some(f => /evil/.test(f.path));
  out.pkgMissing = (await pkg(REQ.slice(1))).missing;
  out.pkgTruncCode = (await pkg(REQ, 2000)).code;
  return out;
});
check(h.shaRecorded, 'the manifest records the SHA-256 of each copied file (3 MB, across chunk edges)');
check(h.allHashed, 'every manifest entry carries a hash');
check(h.deepClean, 'the deep check passes a clean install');
check(h.deepContent === 'content', 'the deep check catches a one-byte change at the right length');
check(h.deepSize === 'size', 'the deep check catches a truncated file');
check(h.deepUnhashed === 'unhashed', 'an old manifest without hashes is reported as unhashed, not as good');
check(h.missingCode === 'missing' && JSON.stringify(h.missingList) === '["MapsZH.big"]',
  'a missing required archive refuses the import and names it');
check(h.copiedNothing, 'nothing is copied when a required archive is missing');
check(JSON.stringify(h.zeroMissing) === '["W3DZH.big"]', 'a zero-byte required archive counts as missing');
check(/German/.test(h.germanErr || '') && /English/.test(h.germanErr || ''),
  'a German install is told the browser build needs the English files');
check(/German/.test(h.germanScan || ''), 'the scan step says the same');
check(h.caseImported, 'a file named in odd case (inizh.BIG) is found and imported');
check(Array.isArray(h.caseScan) && h.caseScan.length === 0, 'the scan finds it too');
check(h.quotaCode === 'quota' && /storage/i.test(h.quotaErr || ''),
  'too little browser storage fails up front with a clear message');
check(h.pkgOk, 'a complete package imports with a hash per file');
check(h.pkgNoTraversal, 'a package entry with ".." is ignored');
check(JSON.stringify(h.pkgMissing) === '["INIZH.big"]', 'a package missing a required archive is refused');
check(h.pkgTruncCode === 'package', 'a truncated package is refused as damaged');

// ---- the optional videos ----
const v = await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry('gx-assets', { recursive: true }).catch(() => {});
  async function put(dir, name, bytes, fill) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(new Uint8Array(bytes).fill(fill || 0)); await w.close();
  }
  const at = async (d, path) => { for (const p of path.split('/')) d = await d.getDirectoryHandle(p, { create: true }); return d; };
  const REQ = ['INIZH.big', 'EnglishZH.big', 'W3DEnglishZH.big', 'WindowZH.big',
               'TexturesZH.big', 'TerrainZH.big', 'W3DZH.big', 'MapsZH.big'];
  const out = {}, base = { music: false, speech: false }, withMovies = { ...base, movies: true };
  const run = (dir, o) => window.GXByo.ingest(dir, { selection: withMovies, ...o });
  const paths = (m) => m.files.filter(f => /bik$/i.test(f.path)).map(f => f.path).sort();
  const src = await root.getDirectoryHandle('v-src', { create: true });
  for (const n of REQ) await put(src, n, 700, n.length);

  // Chosen, but this folder has none: installs, and the manifest does not claim videos.
  const none = await run(src);
  out.none = { paths: paths(none), sel: none.selection };

  // Added later to that install, with every archive held open the way the running game holds it.
  const eng = await at(src, 'Data/English/movies');
  await put(eng, 'EA_LOGO.BIK', 900, 1);
  await put(eng, 'md_usa01_0.bik', 1100, 2);
  await put(eng, 'MD_GLA01_0.bik', 0);
  await put(eng, 'holiday.bik', 5000, 3);
  const w = new Worker(URL.createObjectURL(new Blob([`onmessage = async (e) => {
    try { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('gx-assets');
      self.held = []; for (const n of e.data) held.push(await (await d.getFileHandle(n)).createSyncAccessHandle());
      postMessage('held'); } catch (x) { postMessage(String(x)); } }`])));
  out.held = await new Promise(r => { w.onmessage = (e) => r(e.data); w.postMessage(REQ); });
  try { const m = await run(src); out.added = { paths: paths(m), sel: m.selection, files: m.files.length }; }
  catch (e) { out.added = { err: String(e) }; }
  w.terminate(); await new Promise(r => setTimeout(r, 200));

  const dir = await window.GXByo.getAssetDir(true);
  const verdict = async () => window.GXByoManifest.verify(dir, await window.GXByoManifest.read(dir));
  out.verifyOk = (await verdict()).ok;

  // One video lost: optional, repairable by name, and only that one is copied.
  const movieDir = await at(dir, 'Data/English/Movies');
  await movieDir.removeEntry('EA_LOGO.bik');
  const lost = await verdict();
  out.lost = { missing: lost.missing, required: lost.requiredAffected, groups: lost.groups };
  const said = [];
  const fixed = await run(src, { only: lost.missing, onStatus: (s) => said.push(s) });
  out.fixed = { paths: paths(fixed), copied: said.filter(s => /^Copying.*bik/i.test(s)).length, ok: (await verdict()).ok };

  // Lost again, and gone from the source folder too: the repair ends instead of coming back.
  await movieDir.removeEntry('EA_LOGO.bik'); await eng.removeEntry('EA_LOGO.BIK');
  const gone = await run(src, { only: ['EA_LOGO.bik'] });
  out.gone = { paths: paths(gone), ok: (await verdict()).ok };

  // A video that cannot be read costs only itself.
  const realSlice = Blob.prototype.slice;
  Blob.prototype.slice = function (...a) {
    if (this.size === 1100) throw new DOMException('gone', 'NotReadableError');
    return realSlice.apply(this, a);
  };
  await movieDir.removeEntry('MD_USA01_0.bik');
  try { out.unreadable = { paths: paths(await run(src)) }; } catch (e) { out.unreadable = { err: String(e) }; }
  Blob.prototype.slice = realSlice;

  // A pre-wizard install that had movies is adopted with them as an optional group.
  await put(movieDir, 'EA_LOGO.bik', 10); await put(dir, '.gx-complete', 1);
  const ad = await window.GXByoManifest.adopt(dir);
  out.adopted = { sel: ad.selection, group: ad.files.find(f => f.name === 'EA_LOGO.bik').group };
  return out;
});
check(v.none.paths.length === 0 && !v.none.sel.movies, 'videos chosen but absent: installs, and no videos are recorded');
check(v.held === 'held', `(setup) the archives are held open like a running game holds them: ${v.held}`);
check(JSON.stringify(v.added.paths) === '["Data/English/Movies/EA_LOGO.bik","Data/English/Movies/MD_USA01_0.bik"]',
  `videos can be added to an existing install while its archives are open, under the engine's names (${JSON.stringify(v.added)})`);
check(v.added.sel && v.added.sel.movies === true && v.added.files === 10, 'the manifest records the videos beside the archives');
check(v.verifyOk, 'the install with videos verifies clean');
check(JSON.stringify(v.lost) === '{"missing":["EA_LOGO.bik"],"required":false,"groups":["movies"]}',
  'a lost video is damage to an optional group, so the game can be played without it');
check(v.fixed.paths.length === 2 && v.fixed.copied === 1 && v.fixed.ok, 'a repair copies just the lost video');
check(v.gone.paths.length === 1 && v.gone.ok, 'a repair that cannot find the video drops it instead of asking again');
check(v.unreadable.paths && v.unreadable.paths.length === 0, `an unreadable video does not fail the install (${JSON.stringify(v.unreadable)})`);
check(v.adopted.sel.movies === true && v.adopted.group === 'movies', 'an adopted install keeps its movies as the optional group');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo ingest — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
