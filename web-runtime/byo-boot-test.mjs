// SPDX-License-Identifier: GPL-3.0-only
// Boot routing: given what is in OPFS, does byo-assets.js run the wizard, the repair screen, or
// neither? Asserts on WHICH path was taken, not on the page loading -- every one of these paths
// ends with a page that looks fine.
//
// Runs against a real BYO dist so the script order matches production.
// Prereq: BYO=1 node scripts/build-static.mjs
// Usage:  node web-runtime/byo-boot-test.mjs
import { createServer } from 'node:http';
import { createReadStream, statSync, existsSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.env.DIST || join(repo, 'dist', 'GeneralsMD');
const PORT = Number(process.env.PORT || 8180);

if (!existsSync(join(DIST, 'byo-assets.js'))) {
  console.error(`FAIL: no BYO build at ${DIST}\n      run: BYO=1 node scripts/build-static.mjs`);
  process.exit(1);
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const srv = createServer((q, s) => {
  const p = q.url.split('?')[0];
  const f = join(DIST, p === '/' ? 'index.html' : p);
  s.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  s.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  let st; try { st = statSync(f); } catch { s.writeHead(404).end(); return; }
  s.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream', 'Content-Length': st.size });
  createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext();
const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const page = await ctx.newPage();
const url = `http://127.0.0.1:${PORT}/`;

const seed = (files, extra) => page.evaluate(async ({ files, extra }) => {
  const root = await navigator.storage.getDirectory();
  try { await root.removeEntry('gx-assets', { recursive: true }); } catch (e) {}
  const dir = await root.getDirectoryHandle('gx-assets', { create: true });
  for (const [name, size] of Object.entries(files)) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(new Uint8Array(size)); await w.close();
  }
  for (const [name, text] of Object.entries(extra || {})) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(new Blob([text])); await w.close();
  }
}, { files, extra });

const wizardShowing = () => page.evaluate(() =>
  !!document.querySelector('#gxw-root') && document.querySelector('#gxw-title').textContent);

// --- nothing installed -> first-run wizard ---
await page.goto(url, { waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(2500);
check(await wizardShowing() !== false, 'a fresh browser gets the wizard');

// --- a complete install -> no wizard ---
const MAN = JSON.stringify({
  schema: 1, createdAt: '2026-08-06T00:00:00Z',
  selection: { music: false, speech: false, cinematics: false }, skirmishOnly: false,
  files: [{ name: 'INIZH.big', path: 'INIZH.big', size: 64, group: 'core' }]
});
await seed({ 'INIZH.big': 64 }, { '.gx-manifest.json': MAN });
await page.reload({ waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(2500);
check(await wizardShowing() === false, 'a verified install boots without the wizard');

// --- a truncated file -> repair, not first-run ---
await seed({ 'INIZH.big': 8 }, { '.gx-manifest.json': MAN });
await page.reload({ waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(2500);
const title = await wizardShowing();
check(typeof title === 'string' && /missing/i.test(title),
  'a truncated file opens the REPAIR screen, not the first-run wizard');

// --- a legacy install (marker, no manifest) -> adopted, no wizard ---
await seed({ 'INIZH.big': 64, 'MapsZH.big': 32 }, { '.gx-complete': '1' });
await page.reload({ waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(2500);
check(await wizardShowing() === false,
  'a pre-wizard install is adopted rather than sent through a re-import');
const adopted = await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('gx-assets');
  const fh = await dir.getFileHandle('.gx-manifest.json');
  return JSON.parse(await (await fh.getFile()).text());
});
check(adopted && adopted.inferred === true, 'adoption writes an inferred manifest for next time');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo boot routing — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
