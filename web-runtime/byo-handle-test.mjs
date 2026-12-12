// SPDX-License-Identifier: GPL-3.0-or-later
// Unit test for web/byo-handle.js — persisting the picked folder in IndexedDB so a repair can
// re-import three files instead of two gigabytes. FileSystemDirectoryHandles are
// structured-cloneable in Chromium, which is the whole reason this is possible.
//
// An OPFS handle is used as the stand-in: it survives IDB the same way, and permission() must
// report 'granted' for it without any prompt.
//
// Usage: node web-runtime/byo-handle-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8176);
const src = readFileSync(join(repo, 'web', 'byo-handle.js'), 'utf8');

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><script>${src}</script>`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
// ONE context, TWO pages: separate Playwright contexts are separate storage partitions, so a
// second context would see an empty IndexedDB and the reload check would pass for the wrong
// reason.
const ctx = await browser.newContext();
const page = await ctx.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const saved = await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('fake-install', { create: true });
  const fh = await dir.getFileHandle('INIZH.big', { create: true });
  const w = await fh.createWritable(); await w.write(new Uint8Array(42)); await w.close();
  return { ok: await window.GXByoHandle.save(dir), emptyFirst: true };
});
check(saved.ok === true, 'save() reports success');

const page2 = await ctx.newPage();
await page2.goto(`http://127.0.0.1:${PORT}/`);
const r = await page2.evaluate(async () => {
  const h = await window.GXByoHandle.load();
  if (!h) return { loaded: false };
  const perm = await window.GXByoHandle.permission(h);
  let size = -1;
  try { size = (await (await h.getFileHandle('INIZH.big')).getFile()).size; } catch (e) {}
  return { loaded: true, name: h.name, perm, size };
});

check(r.loaded === true, 'load() returns a handle in a fresh page of the same partition');
check(r.name === 'fake-install', 'the loaded handle is the folder that was saved');
check(r.perm === 'granted', 'permission() reports granted for a handle that needs no prompt');
check(r.size === 42, 'the loaded handle can still read a file — it is live, not a husk');

const gone = await page2.evaluate(async () => {
  await window.GXByoHandle.clear();
  return (await window.GXByoHandle.load()) === null;
});
check(gone, 'clear() removes the stored handle');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo handle — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
