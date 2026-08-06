// SPDX-License-Identifier: GPL-3.0-only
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

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: opfs default — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
