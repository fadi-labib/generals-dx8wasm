// SPDX-License-Identifier: GPL-3.0-or-later
// Unit test for GXByo.scanFolder(). The trick that makes this testable without a user gesture:
// navigator.storage.getDirectory() hands back a FileSystemDirectoryHandle with the same
// interface as the folder picker's, so we build a fake Zero Hour install in OPFS and pass that
// handle straight in. scanFolder cannot tell the difference.
//
// Usage: node web-runtime/byo-scan-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8174);
const files = ['byo-groups.js', 'byo-manifest.js', 'byo-assets.js', 'byo-handle.js', 'byo-wizard.js', 'byo-wizard-steps.js']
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

  // Zero Hour archives in the root; base-game archives in ZH_Generals/. Speech deliberately
  // absent from the root so the scan has something to report as missing.
  for (const n of ['INIZH.big', 'EnglishZH.big', 'W3DEnglishZH.big', 'WindowZH.big',
                   'TexturesZH.big', 'TerrainZH.big', 'W3DZH.big', 'MapsZH.big'])
    await put(fake, n, 1000);
  for (const n of ['Textures.big', 'W3D.big', 'Terrain.big', 'maps.big'])
    await put(sub, n, 2000);
  const scanNoMovies = await window.GXByo.scanFolder(fake);

  // Movies: odd case in directories and names, one empty file, one file the game does not know.
  const at = async (path) => {
    let d = fake;
    for (const p of path.split('/')) d = await d.getDirectoryHandle(p, { create: true });
    return d;
  };
  const eng = await at('data/english/MOVIES');
  await put(eng, 'EA_LOGO.BIK', 5000);
  await put(eng, 'SIZZLE_review.bik', 7000);
  await put(eng, 'MD_USA01_0.bik', 0);
  await put(eng, 'holiday.bik', 9000);
  await put(await at('data/Movies'), 'VS_small.bik', 300);

  const scan = await window.GXByo.scanFolder(fake);

  const bare = await root.getDirectoryHandle('empty-install', { create: true });
  const emptyScan = await window.GXByo.scanFolder(bare);

  // One required archive missing: the scan names it, and the folder step's Next stays disabled.
  const holey = await root.getDirectoryHandle('holey-install', { create: true });
  for (const n of ['INIZH.big', 'EnglishZH.big', 'W3DEnglishZH.big', 'WindowZH.big',
                   'TexturesZH.big', 'TerrainZH.big', 'W3DZH.big'])
    await put(holey, n, 1000);
  const holeyScan = await window.GXByo.scanFolder(holey);
  const folderStep = window.GXByoSteps.FIRST_RUN.find(s => s.id === 'folder');
  const canFull = folderStep.canAdvance({ scan });
  const canHoley = folderStep.canAdvance({ scan: holeyScan });

  return { scan, noMovies: scanNoMovies.groups.movies, emptyBytes: emptyScan.groups.core.bytes, emptyFound: emptyScan.groups.core.found.length,
    holeyMissing: holeyScan.missingRequired, holeyMsg: holeyScan.missingMessage, canFull, canHoley };
});

const g = r.scan.groups;
check(g.core.found.length === 6, 'core group finds all six root archives');
check(g.core.bytes === 6000, 'core group sums the right byte total');
check(g.ingame.found.length === 6, 'in-game group finds root and ZH_Generals archives together');
check(g.ingame.bytes === 2000 * 4 + 1000 * 2, 'in-game group sums across both folders');
check(g.speech.found.length === 0, 'speech reports nothing found when absent');
check(g.speech.missing.length > 0, 'speech names the archives it could not find');
check(g.speech.bytes === 0, 'an absent group sizes to zero');
check(r.scan.hasBase === true, 'detects the ZH_Generals base-game subfolder');
check(r.noMovies.found.length === 0 && r.noMovies.bytes === 0, 'a folder without movies scans to no videos, without an error');
check(JSON.stringify([...g.movies.found].sort()) === '["EA_LOGO.bik","VS_small.bik","sizzle_review.bik"]',
  `finds movies in any case under the engine's names, not the empty or the unknown one (${g.movies.found})`);
check(g.movies.bytes === 12300, 'sums the bytes of the movies that would be copied');
check(r.scan.totalRequiredBytes === g.core.bytes + g.ingame.bytes, 'required total is core + in-game');
check(JSON.stringify(r.scan.missingRequired) === '[]' && r.scan.missingMessage === null,
  'a complete install has no missing required archives');
check(JSON.stringify(r.holeyMissing) === '["MapsZH.big"]' && /MapsZH\.big/.test(r.holeyMsg || ''),
  'a missing required archive is named by the scan');
check(r.canFull === true && r.canHoley === false,
  'the folder step only advances when every required Zero Hour archive is present');
check(r.emptyFound === 0 && r.emptyBytes === 0, 'an empty folder scans to nothing rather than throwing');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo scan — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
