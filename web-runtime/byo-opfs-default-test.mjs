// SPDX-License-Identifier: GPL-3.0-or-later
// On-demand OPFS reads must be the DEFAULT (spec D1) with ?opfs=0 as the escape hatch — the
// wizard tells the player their data stays on disk, and that is only true on this path.
//
// This checks the switch, not the reads. Proof that reads actually happen is
// web-runtime/opfs-archive-test.mjs, which asserts opfs.read.count > 0 — run that WITHOUT a
// query string after this task, because the in-RAM fallback boots identically and "it worked"
// is not evidence here.
//
// Usage: node web-runtime/byo-opfs-default-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8181);
const files = ['byo-groups.js', 'byo-manifest.js', 'byo-handle.js', 'byo-assets.js']
  .map(f => readFileSync(join(repo, 'web', f), 'utf8'));

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><body>${files.map(f => `<script>${f}</script>`).join('')}`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const ask = async (query) => {
  await page.goto(`http://127.0.0.1:${PORT}/${query}`);
  return page.evaluate(() => window.GXByo.opfsRequested());
};

check(await ask('') === true, 'on-demand reads are ON with no query string');
check(await ask('?opfs=1') === true, 'on-demand reads stay ON with the old ?opfs=1');
check(await ask('?opfs=0') === false, '?opfs=0 turns them off');
check(await ask('?room=ABCD-1234') === true, 'an unrelated query parameter does not turn them off');
check(await ask('?foo=1&opfs=0&bar=2') === false, '?opfs=0 is honoured mid-query-string');

// --- I5: a downgrade to the in-RAM mount must leave a trace, not just a console.warn ---
// The fallback boots IDENTICALLY to the on-demand path, which is exactly why it went unnoticed:
// the wizard had already promised the player their data would stay on disk. This page is served
// without COOP/COEP, so crossOriginIsolated is false and mountViaOpfs cannot run at all -- the
// same shape as the other four failure cases (missing engine exports, control-block allocation,
// non-shared memory, worker timeout), all of which now route through the same recorder.
//
// preRun is invoked by hand: there is no engine here, so nothing else would ever call it. Module
// is stubbed down to what mountToFS touches.
await page.goto(`http://127.0.0.1:${PORT}/`);
await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  try { await root.removeEntry('gx-assets', { recursive: true }); } catch (e) {}
  const dir = await root.getDirectoryHandle('gx-assets', { create: true });
  const fh = await dir.getFileHandle('INIZH.big', { create: true });
  const w = await fh.createWritable(); await w.write(new Uint8Array(64)); await w.close();
  await window.GXByoManifest.write(dir, {
    schema: 1, createdAt: 'x', selection: { music: false, speech: false }, skirmishOnly: false,
    files: [{ name: 'INIZH.big', path: 'INIZH.big', size: 64, group: 'core' }]
  });

  window.__written = [];
  window.Module.FS = { writeFile: (p) => window.__written.push(p), mkdirTree: () => {} };
  window.Module.addRunDependency = () => {};
  window.Module.removeRunDependency = () => { window.__released = true; };
  window.Module.arguments = [];
  window.__gxOpfs = undefined;
  window.Module.preRun[0]();
});
await page.waitForFunction(() => window.__released === true, null, { timeout: 10000 });
const gx = await page.evaluate(() => window.__gxOpfs);
check(!!gx && gx.on === false, 'a browser that cannot do on-demand reads records __gxOpfs.on === false (I5)');
check(!!gx && typeof gx.reason === 'string' && gx.reason.length > 0,
  'the downgrade carries a reason, so the state is inspectable and not merely logged (I5)');
check(await page.evaluate(() => window.__written.indexOf('/INIZH.big') >= 0),
  'the in-RAM fallback still mounted the archive (the downgrade is a downgrade, not a failure)');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: opfs default — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
