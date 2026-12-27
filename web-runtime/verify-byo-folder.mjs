// SPDX-License-Identifier: GPL-3.0-or-later
// Prove the BYO wizard can read a game folder — without a human at the folder picker.
//
// The trick is byo-scan-test's: navigator.storage.getDirectory() hands back a
// FileSystemDirectoryHandle with the same interface showDirectoryPicker() returns, so the
// folder under test is mirrored into OPFS and the REAL wizard code (GXByo.scanFolder +
// GXByo.ingest, verbatim from web/) runs against that handle. It cannot tell the difference.
//
// What PASS means: the wizard's scan finds every archive of every group with no missing
// entries, and a full ingest copies them into the gx-assets install with the manifest the
// boot verifier reads. What it does NOT prove: the picker gesture itself, or gameplay —
// boot-from-OPFS is byo-boot-test's job.
//
// Usage: node web-runtime/verify-byo-folder.mjs <folder>   (e.g. build/asset-work/retail-extract)
import { createServer } from 'node:http';
import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const FOLDER = process.argv[2];
if (!FOLDER) { console.error('usage: node web-runtime/verify-byo-folder.mjs <folder>'); process.exit(2); }
const PORT = Number(process.env.PORT || 8185);

const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else files.push({ rel: relative(FOLDER, p), size: st.size });
  }
})(FOLDER);

const page_src = ['byo-groups.js', 'byo-manifest.js', 'byo-handle.js', 'byo-assets.js']
  .map(f => readFileSync(join(repo, 'web', f), 'utf8')).join('\n');

const srv = createServer((q, s) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  if (u === '/') {
    s.writeHead(200, { 'Content-Type': 'text/html' });
    // byo-assets.js registers Module.preRun at load; a bare object satisfies it.
    s.end(`<!doctype html><body><script>var Module={preRun:[]};</script><script>${page_src}</script>`);
  } else if (u === '/index.json') {
    s.writeHead(200, { 'Content-Type': 'application/json' });
    s.end(JSON.stringify(files));
  } else if (u.startsWith('/f/')) {
    const rel = u.slice(3);
    if (!files.some(f => f.rel === rel)) { s.writeHead(404).end(); return; }
    s.writeHead(200, { 'Content-Type': 'application/octet-stream',
      'Content-Length': statSync(join(FOLDER, rel)).size });
    createReadStream(join(FOLDER, rel)).pipe(s);
  } else s.writeHead(404).end();
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const failures = [];
const check = (ok, msg, extra) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`);
  if (!ok) failures.push(msg);
};

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
page.on('console', m => { if (m.type() === 'warning') console.log('  [page]', m.text()); });
await page.goto(`http://127.0.0.1:${PORT}/`);

console.log(`mirroring ${files.length} files into OPFS (${(files.reduce((s, f) => s + f.size, 0) / 1073741824).toFixed(2)} GB)…`);
await page.evaluate(async () => {
  const files = await (await fetch('/index.json')).json();
  const root = await navigator.storage.getDirectory();
  const mirror = await root.getDirectoryHandle('mirror-install', { create: true });
  for (const f of files) {
    const parts = f.rel.split('/');
    let dir = mirror;
    for (let i = 0; i < parts.length - 1; i++)
      dir = await dir.getDirectoryHandle(parts[i], { create: true });
    const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
    const w = await fh.createWritable();
    await (await fetch('/f/' + f.rel)).body.pipeTo(w);   // stream, never buffer whole archives
  }
});

// --- the wizard's READ step, verbatim ---------------------------------------------------------
const scan = await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const mirror = await root.getDirectoryHandle('mirror-install');
  return await window.GXByo.scanFolder(mirror);
});
for (const id of Object.keys(scan.groups)) {
  const g = scan.groups[id];
  if (id === 'movies' && !g.found.length) continue;   // optional, and an install may not have them
  check(g.missing.length === 0,
    `group "${g.label}": all ${g.found.length} archives found`,
    'missing: ' + g.missing.join(', '));
}
check(scan.hasBase, 'the base-game subfolder (ZH_Generals/) is recognised');
check(scan.totalRequiredBytes > 800 * 1048576,
  `required groups are plausibly sized (${(scan.totalRequiredBytes / 1048576).toFixed(0)} MB)`);

// --- the wizard's IMPORT step, verbatim -------------------------------------------------------
const result = await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const mirror = await root.getDirectoryHandle('mirror-install');
  await window.GXByo.ingest(mirror, { selection: { music: true, speech: true } });
  // Read back what landed in the real install dir, plus the manifest the boot verifier uses.
  const assets = await root.getDirectoryHandle('gx-assets');
  const listing = {};
  async function walk(dir, prefix) {
    for await (const e of dir.values()) {
      if (e.kind === 'directory') await walk(e, prefix + e.name + '/');
      else listing[prefix + e.name] = (await e.getFile()).size;
    }
  }
  await walk(assets, '');
  const manifest = await window.GXByoManifest.read(assets);
  return { listing, manifestEntries: manifest ? manifest.files.length : 0 };
});
const bigsInstalled = Object.keys(result.listing).filter(n => n.toLowerCase().endsWith('.big'));
const cursorsInstalled = Object.keys(result.listing).filter(n => n.startsWith('Data/Cursors/'));
const scriptsInstalled = Object.keys(result.listing).filter(n => n.startsWith('Data/Scripts/'));
check(bigsInstalled.length === 22, 'ingest installed all 22 archives', String(bigsInstalled.length));
check(scriptsInstalled.length === 3, 'ingest installed the 3 skirmish-AI script files', String(scriptsInstalled.length));
check(cursorsInstalled.length === 52, 'ingest installed all 52 cursor files', String(cursorsInstalled.length));
check(result.manifestEntries >= 25, `the boot manifest exists (${result.manifestEntries} entries)`);
// Sizes must survive the trip: source folder -> OPFS mirror -> wizard copy.
let sizeMismatch = '';
for (const f of files) {
  const installedAs = f.rel.startsWith('ZH_Generals/') ? f.rel.slice('ZH_Generals/'.length) : f.rel;
  if (installedAs in result.listing && result.listing[installedAs] !== f.size)
    sizeMismatch = `${installedAs}: ${result.listing[installedAs]} != ${f.size}`;
}
check(!sizeMismatch, 'every installed file is byte-for-byte the source size', sizeMismatch);

await browser.close(); srv.close();
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: wizard reads ${FOLDER} — ${failures.length} failing check(s)`);
process.exit(failures.length ? 1 : 0);
