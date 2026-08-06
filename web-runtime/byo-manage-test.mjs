// SPDX-License-Identifier: GPL-3.0-only
// The Manage screen: change what is installed, delete everything, and run the deep (hash) check.
//
// The deep check is the ONE place this feature may claim more than "present and the expected
// length", because it is the only one that reads the bytes. The boot check must not borrow that
// language, which is why the two are tested separately.
//
// Usage: node web-runtime/byo-manage-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8182);
const files = ['byo-groups.js', 'byo-manifest.js', 'byo-handle.js', 'byo-wizard.js',
  'byo-wizard-steps.js'].map(f => readFileSync(join(repo, 'web', f), 'utf8'));

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><body>${files.map(f => `<script>${f}</script>`).join('')}`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('gx-assets', { create: true });
  const put = async (n, size) => {
    const fh = await dir.getFileHandle(n, { create: true });
    const w = await fh.createWritable(); await w.write(new Uint8Array(size)); await w.close();
  };
  await put('INIZH.big', 100);
  await put('MapsZH.big', 200);
  await window.GXByoManifest.write(dir, {
    schema: 1, createdAt: 'x',
    selection: { music: false, speech: false }, skirmishOnly: false,
    files: [
      { name: 'INIZH.big', path: 'INIZH.big', size: 100, group: 'core' },
      { name: 'MapsZH.big', path: 'MapsZH.big', size: 200, group: 'ingame' }
    ]
  });
  window.__result = null;
  window.GXByo = {
    getAssetDir: async () => dir,
    ingest: async () => ({ files: [] }),
    probeCapabilities: async () => ({ picker: true, secure: true, isolated: true,
      quotaBytes: 6e9, usageBytes: 0, freeBytes: 6e9, opfsReads: true, blocking: null }),
    OPFS_DIR: 'gx-assets'
  };
  window.GXByoWizard.__setSteps(window.GXByoSteps.MANAGE);
  window.GXByoWizard.run({ mode: 'manage' }).then(r => { window.__result = r; });
});
await page.waitForTimeout(300);

let text = await page.textContent('#gxw-host');
check(/300 bytes|0\.00 GB|installed/i.test(text), 'shows what is currently installed');
check(await page.evaluate(() => !!document.querySelector('#gxw-deep-check')), 'offers a deep check');
check(await page.evaluate(() => !!document.querySelector('#gxw-change')), 'offers to change the selection');
check(await page.evaluate(() => !!document.querySelector('#gxw-delete')), 'offers to delete everything');

await page.click('#gxw-deep-check');
await page.waitForFunction(() => /checked|match|complete/i.test(document.querySelector('#gxw-host').textContent),
  null, { timeout: 10000 });
text = await page.textContent('#gxw-host');
check(/2 file/.test(text), 'the deep check reports how many files it read');
check(!/verified/i.test(text) || /contents/i.test(text),
  'the deep check does not use bare "verified" without saying contents were read');

await page.click('#gxw-delete');
await page.click('#gxw-delete-confirm');
// Wait for run() to resolve first -- that is the deletion chain's own completion signal, so
// checking directory state only afterwards avoids racing the removeEntry() still in flight.
await page.waitForFunction(() => window.__result !== null, null, { timeout: 5000 });
const gone = await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  try {
    const dir = await root.getDirectoryHandle('gx-assets');
    for await (const e of dir.values()) return false;
  } catch (e) { return true; }
  return true;
});
check(gone, 'deleting removes the installed data');
const result = await page.evaluate(() => window.__result);
check(result && result.action === 'deleted', 'deleting resolves run() with action "deleted"');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo manage — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
