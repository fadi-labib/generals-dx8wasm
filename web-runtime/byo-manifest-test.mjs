// SPDX-License-Identifier: GPL-3.0-or-later
// Unit test for web/byo-manifest.js. Uses a real OPFS directory as the asset dir — no engine,
// no game data. verify() is the load-bearing part: it must catch a missing file and a TRUNCATED
// one, because those are the two failures OPFS actually produces (eviction, interrupted write).
//
// Usage: node web-runtime/byo-manifest-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8172);
const groups = readFileSync(join(repo, 'web', 'byo-groups.js'), 'utf8');
const manifest = readFileSync(join(repo, 'web', 'byo-manifest.js'), 'utf8');

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><script>${groups}</script><script>${manifest}</script>`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const r = await page.evaluate(async () => {
  const M = window.GXByoManifest;
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('gx-assets', { create: true });

  async function put(name, bytes) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(new Uint8Array(bytes));
    await w.close();
  }

  // Same intermediate-directory-creation shape as writeToOPFS in web/byo-assets.js: walk the
  // path, creating each directory component, then write the leaf file.
  async function putNested(relPath, bytes) {
    const parts = relPath.split('/');
    let d = dir;
    for (let i = 0; i < parts.length - 1; i++) {
      d = await d.getDirectoryHandle(parts[i], { create: true });
    }
    const fh = await d.getFileHandle(parts[parts.length - 1], { create: true });
    const w = await fh.createWritable();
    await w.write(new Uint8Array(bytes));
    await w.close();
  }

  await put('INIZH.big', 100);
  await put('MapsZH.big', 200);
  await put('SpeechEnglishZH.big', 300);
  await putNested('Data/Scripts/probe.txt', 42);

  const man = {
    schema: 1, createdAt: '2026-08-06T00:00:00Z',
    selection: { music: false, speech: true },
    skirmishOnly: false,
    files: [
      { name: 'INIZH.big', path: 'INIZH.big', size: 100, group: 'core' },
      { name: 'MapsZH.big', path: 'MapsZH.big', size: 200, group: 'ingame' },
      { name: 'SpeechEnglishZH.big', path: 'SpeechEnglishZH.big', size: 300, group: 'speech' },
      { name: 'probe.txt', path: 'Data/Scripts/probe.txt', size: 42, group: 'core' },
    ]
  };

  const out = {};
  await M.write(dir, man);
  out.roundTrip = JSON.stringify(await M.read(dir)) === JSON.stringify(man);
  out.clean = await M.verify(dir, man);

  // Truncate the speech archive: present, but short. This is the interrupted-write case.
  await put('SpeechEnglishZH.big', 10);
  out.truncated = await M.verify(dir, man);

  // Remove it entirely: the eviction case, optional group only.
  await dir.removeEntry('SpeechEnglishZH.big');
  out.missingOptional = await M.verify(dir, man);

  // Remove a required archive.
  await dir.removeEntry('MapsZH.big');
  out.missingRequired = await M.verify(dir, man);

  // Truncate the nested file: proves the getDirectoryHandle traversal in sizeOf() is exercised
  // on the failure path too, not just when everything matches.
  await putNested('Data/Scripts/probe.txt', 5);
  out.nestedTruncated = await M.verify(dir, man);

  // Absent manifest reads as null rather than throwing.
  await dir.removeEntry(M.NAME);
  out.readsNull = (await M.read(dir)) === null;

  // Adoption: a legacy install (files + .gx-complete, no manifest) must be adopted from what is
  // on disk, not re-imported. Clear the leftover nested probe file from the verify() checks above
  // so the directory holds exactly the two archives being adopted.
  await dir.removeEntry('Data', { recursive: true });
  await put('INIZH.big', 100);
  await put('MapsZH.big', 200);
  {
    const fh = await dir.getFileHandle('.gx-complete', { create: true });
    const w = await fh.createWritable(); await w.write(new Blob(['1'])); await w.close();
  }
  const adopted = await M.adopt(dir);
  out.adoptedInferred = adopted && adopted.inferred === true;
  out.adoptedCount = adopted ? adopted.files.length : -1;
  out.adoptedNoMarker = adopted ? !adopted.files.some(f => f.name === '.gx-complete') : false;
  out.adoptedGroups = adopted ? adopted.files.map(f => f.group) : [];
  out.adoptedVerifies = adopted ? (await M.verify(dir, adopted)).ok : false;

  // The same two archives with NO .gx-complete: that is an INTERRUPTED import (the tab was
  // closed after two archives were written), not a legacy install -- the pre-wizard build wrote
  // the marker only after a successful import. Adopting it would synthesise a manifest from a
  // half-copied tree, verify() would pass forever against those sizes, and the game would boot
  // into missing assets with no repair ever offered.
  await dir.removeEntry('.gx-complete');
  out.adoptNoMarker = await M.adopt(dir);

  // An empty directory has nothing to adopt.
  await dir.removeEntry('INIZH.big');
  await dir.removeEntry('MapsZH.big');
  await dir.removeEntry(M.NAME).catch(() => {});
  out.adoptEmpty = await M.adopt(dir);

  return out;
});

check(r.roundTrip, 'write then read returns the same manifest');
check(r.clean.ok === true, 'a matching install verifies ok');
check(r.clean.missing.length === 0 && r.clean.short.length === 0, 'a matching install reports nothing wrong');
check(r.truncated.ok === false, 'a truncated file fails verification');
check(r.truncated.short.length === 1 && r.truncated.short[0].name === 'SpeechEnglishZH.big',
  'the truncated file is named, with want and got');
check(r.truncated.requiredAffected === false, 'a truncated OPTIONAL group does not flag requiredAffected');
check(r.missingOptional.missing.indexOf('SpeechEnglishZH.big') >= 0, 'a missing file is reported');
check(r.missingOptional.groups.indexOf('speech') >= 0, 'the affected group is reported');
check(r.missingRequired.requiredAffected === true, 'a missing REQUIRED archive flags requiredAffected');
check(r.clean.missing.indexOf('probe.txt') === -1, 'a nested-path file at the right size verifies clean (getDirectoryHandle traversal)');
check(r.nestedTruncated.short.some(x => x.name === 'probe.txt' && x.want === 42 && x.got === 5),
  'a truncated nested-path file is caught via the same directory traversal');
check(r.readsNull, 'read() returns null when there is no manifest');
check(r.adoptedInferred, 'adopt() marks the manifest inferred');
check(r.adoptedCount === 2, 'adopt() finds both archives on disk');
check(r.adoptedNoMarker, 'adopt() excludes the .gx-complete marker from files');
check(r.adoptedGroups.indexOf('core') >= 0 && r.adoptedGroups.indexOf('ingame') >= 0,
  'adopt() assigns each archive its group');
check(r.adoptedVerifies, 'an adopted manifest verifies clean against the same directory');
check(r.adoptNoMarker === null,
  'adopt() returns null for archives WITHOUT .gx-complete — an interrupted import is not a legacy install');
check(r.adoptEmpty === null, 'adopt() returns null when there is nothing installed');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo-manifest — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
