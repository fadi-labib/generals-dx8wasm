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
  // Deliberately NOT imported: ~282 MB of Bink video for a path that does not reach the player.
  const movies = await dataDir.getDirectoryHandle('Movies', { create: true });
  await put(movies, 'intro.bik', 4096);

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
    skirmishOnly: man.skirmishOnly,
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
  'Data/Movies is deliberately NOT imported (~282 MB of Bink for a path that does not play)');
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
check(/No game files found/.test(r.wrongFolderRepairError || ''),
  'a genuinely wrong folder still fails on a repair too — the error moved, it did not go away');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo ingest — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
