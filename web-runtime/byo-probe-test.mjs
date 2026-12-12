// SPDX-License-Identifier: GPL-3.0-or-later
// Unit test for GXByo.probeCapabilities() — wizard step 1. Runs against a page served WITH
// COOP/COEP (so crossOriginIsolated is true) and again WITHOUT them, because the second case
// is the one that must be caught before the wizard promises anything.
//
// Usage: node web-runtime/byo-probe-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8173);
const files = ['byo-groups.js', 'byo-manifest.js', 'byo-assets.js']
  .map(f => readFileSync(join(repo, 'web', f), 'utf8'));

// /isolated sends COOP/COEP; / does not.
const srv = createServer((q, s) => {
  if (q.url.startsWith('/isolated')) {
    s.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    s.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  }
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html>${files.map(f => `<script>${f}</script>`).join('')}`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

async function probe(path) {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${PORT}${path}`);
  const out = await page.evaluate(() => window.GXByo.probeCapabilities());
  await page.close();
  return out;
}

const iso = await probe('/isolated');
const plain = await probe('/');

check(typeof iso.picker === 'boolean', 'reports picker support as a boolean');
check(iso.isolated === true, 'detects cross-origin isolation when the headers are sent');
check(plain.isolated === false, 'detects the ABSENCE of cross-origin isolation');
check(iso.opfsReads === true, 'on-demand reads are available when isolated');
check(plain.opfsReads === false, 'on-demand reads are unavailable without isolation');
check(typeof iso.quotaBytes === 'number' && iso.quotaBytes > 0, 'reports a storage quota');
check(typeof iso.freeBytes === 'number', 'reports free bytes');
check(iso.freeBytes <= iso.quotaBytes, 'free never exceeds quota');
check(iso.picker ? iso.blocking === null : typeof iso.blocking === 'string',
  'blocking is null when usable, a reason string when not');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo probe — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
