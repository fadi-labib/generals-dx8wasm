// SPDX-License-Identifier: GPL-3.0-or-later
// Boot routing: given what is in OPFS, does byo-assets.js run the wizard, the repair screen, or
// neither? Asserts on WHICH path was taken, not on the page loading -- every one of these paths
// ends with a page that looks fine.
//
// The absence of a wizard is not evidence of a successful boot (a reviewer proved this: stub
// mountToFS to a no-op, or make the preRun dependency release conditional on something false,
// and the "no wizard" checks below still pass). Routes 2 and 4 therefore also assert that the
// engine actually progressed past preRun and mounted the seeded file: bootCompleted() waits for
// BOTH a console log that only fires from inside main() (proving the run dependency was released
// and the engine started) AND Module.FS.stat() on the seeded file (proving the mount itself
// happened, not just that something unblocked it).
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
const consoleLog = [];
page.on('console', m => consoleLog.push(m.text()));
const url = `http://127.0.0.1:${PORT}/`;

const seed = (pg, files, extra) => pg.evaluate(async ({ files, extra }) => {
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

const wizardShowing = (pg) => (pg || page).evaluate(() =>
  !!document.querySelector('#gxw-root') && document.querySelector('#gxw-title').textContent);

// Positive boot assertion (findings B/C): a console message that only fires from application
// code well after preRun released its run dependency, PLUS the seeded file actually present in
// the engine FS. Neither alone is enough -- verified against real sabotage before this shipped:
//   - dependency held forever (never released): FS.stat succeeds (mount ran), the log never does.
//   - mountToFS made a no-op: the log still fires (engine still starts), FS.stat fails.
async function bootCompleted(pg, file, logsRef, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 15000);
  while (Date.now() < deadline) {
    const sawLog = logsRef.some(l => /\[INI\]/.test(l));
    const mounted = await pg.evaluate((f) => {
      try { window.Module.FS.stat('/' + f); return true; } catch (e) { return false; }
    }, file).catch(() => false);
    if (sawLog && mounted) return true;
    await pg.waitForTimeout(250);
  }
  return false;
}

// --- nothing installed -> first-run wizard ---
await page.goto(url, { waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(2500);
check(await wizardShowing() !== false, 'a fresh browser gets the wizard');

// --- a complete install -> no wizard, and the engine actually boots ---
const MAN = JSON.stringify({
  schema: 1, createdAt: '2026-08-06T00:00:00Z',
  selection: { music: false, speech: false }, skirmishOnly: false,
  files: [{ name: 'INIZH.big', path: 'INIZH.big', size: 64, group: 'core' }]
});
await seed(page, { 'INIZH.big': 64 }, { '.gx-manifest.json': MAN });
consoleLog.length = 0;
await page.reload({ waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(2500);
check(await wizardShowing() === false, 'a verified install boots without the wizard');
check(await bootCompleted(page, 'INIZH.big', consoleLog),
  'the engine actually starts and the file is mounted (not just "no wizard shown")');

// --- a truncated file -> repair, not first-run ---
// On-demand OPFS reads are the default now (spec D1): the worker from the boot above still
// holds an exclusive sync access handle on INIZH.big for as long as this page stays loaded, so
// overwriting the file here would race a live lock. Navigate off-page first (any same-origin
// URL; OPFS is origin-scoped, not path-scoped) so the old page and its worker are torn down and
// the handle releases, then navigate back to pick up the truncated file.
await page.goto(`http://127.0.0.1:${PORT}/__release`, { waitUntil: 'load' });
await seed(page, { 'INIZH.big': 8 }, { '.gx-manifest.json': MAN });
await page.goto(url, { waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(2500);
const title = await wizardShowing();
check(typeof title === 'string' && /missing/i.test(title),
  'a truncated file opens the REPAIR screen, not the first-run wizard');

// --- finding A: a failed repair install must not dead-end at "Start over" ---
// The repair flow's step list ([repair, install, ready]) has no 'folder' step; the "Start over"
// button on the install error screen used to goTo('folder') directly, which failed silently and
// left run()'s promise (and the boot-time run dependency) unresolved forever. Jump straight to
// the install step (as if "Repair" had been clicked with permission granted), force ingest to
// reject, and confirm "Start over" actually gets somewhere instead of leaving the wizard frozen.
await page.evaluate(() => {
  window.GXByo.ingest = function () { return Promise.reject(new Error('sabotage: forced ingest failure')); };
  var wctx = window.GXByoWizard.__ctx();
  wctx.dirHandle = {};
  wctx.goTo('install');
});
await page.waitForFunction(() => {
  var h = document.querySelector('#gxw-host');
  return !!h && /start over/i.test(h.textContent);
}, { timeout: 8000 });
await page.click('#gxw-host button');
await page.waitForTimeout(300);
const titleAfterStartOver = await wizardShowing();
check(titleAfterStartOver === 'Find your game',
  '"Start over" after a failed repair install switches to first-run and reaches the folder step (finding A)');

// --- the .gxpkg route boots IN PLACE: pick step -> "Ready to play" -> Play -> engine, no reload ---
// The wizard is sitting on 'Find your game' (first-run flow, entered from the repair prompt above
// -- a real path: repair -> "Start over" -> import a package). The package button used to
// short-circuit into its own "Reload and play" screen that never reached the shell's completion
// path; it now lands on the same 'ready' step as the folder flow, and Play resolves run() so
// decideAndPrepare mounts and releases the run dependency in THIS page. Two things are asserted
// separately, because either alone can be faked: the positive bootCompleted() pair (INI log +
// FS.stat) says the engine booted; a window-scoped marker that any reload would destroy says it
// happened in place.
//   showOpenFilePicker cannot run headless, so it is stubbed to hand back a File holding a real
//   ustar built right here (the eight required Zero Hour archives, tiny fakes -- a package
//   missing any of them is now refused before anything is written). Everything downstream -- the button handler,
//   GXByo.ingestPackage's tar parser, the OPFS writes, the manifest, the boot verifier, the mount
//   -- is production code.
await page.evaluate(() => {
  window.__gxNoReloadMarker = 'set-before-package-import';
  function tarEntry(name, bytes) {
    const hdr = new Uint8Array(512);
    const put = (s, off) => { for (let i = 0; i < s.length; i++) hdr[off + i] = s.charCodeAt(i); };
    put(name, 0); put('0000644\0', 100); put('0000000\0', 108); put('0000000\0', 116);
    put(bytes.length.toString(8).padStart(11, '0') + '\0', 124); put('00000000000\0', 136);
    put('        ', 148); hdr[156] = 48; put('ustar\0', 257); put('00', 263);
    let sum = 0; for (let i = 0; i < 512; i++) sum += hdr[i];
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    const body = new Uint8Array(Math.ceil(bytes.length / 512) * 512); body.set(bytes);
    return [hdr, body];
  }
  const parts = [];
  for (const n of ['INIZH.big', 'EnglishZH.big', 'W3DEnglishZH.big', 'WindowZH.big',
                   'TexturesZH.big', 'TerrainZH.big', 'W3DZH.big', 'MapsZH.big'])
    parts.push(...tarEntry(n, new Uint8Array(64)));
  const file = new File([...parts, new Uint8Array(1024)], 'ZeroHour.gxpkg');
  window.showOpenFilePicker = async () => [{ getFile: async () => file }];
});
consoleLog.length = 0;
await page.click('#gxw-host button:has-text(".gxpkg")');
const reachedReady = await page.waitForFunction(() =>
  document.querySelector('#gxw-title') && document.querySelector('#gxw-title').textContent === 'Ready to play',
  null, { timeout: 15000 }).then(() => true).catch(() => false);
check(reachedReady, 'a .gxpkg import lands on the "Ready to play" step, not on a reload prompt',
  `title now: ${await wizardShowing()}`);
check(await page.evaluate(() => !/reload/i.test(document.querySelector('#gxw-host').textContent)),
  'the screen after a package import does not ask for a reload');
check(await page.evaluate(() => document.querySelector('#gxw-next').textContent) === 'Play',
  'its action button says Play');
await page.click('#gxw-next', { timeout: 5000 }).catch(() => {});   // disabled Next = a red route, not a crash
check(await bootCompleted(page, 'INIZH.big', consoleLog),
  'Play boots the engine in place: run dependency released, the package\'s archive mounted');
check(await wizardShowing() === false, 'the wizard is gone once the game boots');
check(await page.evaluate(() => window.__gxNoReloadMarker) === 'set-before-package-import',
  'no reload happened on the package route (the page-scoped marker survived)');

// --- a legacy install (marker, no manifest) -> adopted, no wizard, and the engine boots ---
// The page above booted for real, so its OPFS worker now holds INIZH.big; release it before seeding.
await page.goto(`http://127.0.0.1:${PORT}/__release`, { waitUntil: 'load' });
await seed(page, { 'INIZH.big': 64, 'MapsZH.big': 32 }, { '.gx-complete': '1' });
consoleLog.length = 0;
await page.goto(url, { waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(2500);
check(await wizardShowing() === false,
  'a pre-wizard install is adopted rather than sent through a re-import');
check(await bootCompleted(page, 'INIZH.big', consoleLog),
  'the adopted install actually boots the engine (not just "no wizard shown")');
const adopted = await page.evaluate(async () => {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('gx-assets');
    const fh = await dir.getFileHandle('.gx-manifest.json');
    return JSON.parse(await (await fh.getFile()).text());
  } catch (e) { return null; }
});
check(adopted && adopted.inferred === true, 'adoption writes an inferred manifest for next time');

// `page` is done, but its on-demand OPFS worker (spec D1 default) still holds an exclusive sync
// access handle on INIZH.big as long as the page stays open, which would race the seed() below
// on the same origin's OPFS bucket. Close it so the handle releases before page2 writes.
await page.close();

// --- finding D: a missing GXByoSteps at boot must fall back, not hang ---
// No load-order corruption needed -- addInitScript runs before any page script, so GXByoSteps
// simply never exists by the time preRun runs much later. This exercises the guard in
// Module.preRun (not the wizard-internal setFlow checks, which routes 2-4 already cover
// indirectly since they never hit this branch).
const page2 = await ctx.newPage();
const logs2 = [];
page2.on('console', m => logs2.push(m.text()));
await page2.addInitScript(() => Object.defineProperty(
  window, 'GXByoSteps', { get: () => undefined, set: () => {}, configurable: true }));
// OPFS already holds valid, adopted data from the previous test. On the default on-demand path
// (spec D1), visiting `url` directly would mount it immediately and hold an exclusive sync
// access handle open for as long as the page stays loaded -- racing the seed() below on the
// same origin's OPFS bucket. Seed off-page first, then navigate to `url` once for the actual
// boot under test.
await page2.goto(`http://127.0.0.1:${PORT}/__release`, { waitUntil: 'load' });
await seed(page2, { 'INIZH.big': 64 }, { '.gx-manifest.json': MAN });
await page2.goto(url, { waitUntil: 'load', timeout: 30000 });
await page2.waitForTimeout(2500);
check(logs2.some(l => /GXByoWizard\/GXByoSteps missing/.test(l)),
  'a missing GXByoSteps at boot logs the fallback guard (finding D)');
check(await wizardShowing(page2) === false, 'the fallback mounts directly, without the wizard');
check(await bootCompleted(page2, 'INIZH.big', logs2),
  'the fallback mount still boots the engine and releases the run dependency (finding D)');
await page2.close();

// --- the FOLDER route boots in place too: install -> ready -> Play -> engine, no reload ---
// Before 2026-08-27 decideAndPrepare did `await run(); location.reload()` for every first-run
// result, so even the folder flow cost a reload after "Play". Now a completed install falls
// through to the same verify + mount the returning-player path uses. A directory handle cannot
// exist headless, so GXByo.ingest is stubbed to do what the real one does with one -- write the
// archive and the manifest into OPFS and resolve the manifest; the wizard's install step, the
// ready step, run()'s resolution, the re-read, the verify and the mount are all production code.
const page3 = await ctx.newPage();
const logs3 = [];
page3.on('console', m => logs3.push(m.text()));
await page3.goto(`http://127.0.0.1:${PORT}/__release`, { waitUntil: 'load' });
await page3.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  try { await root.removeEntry('gx-assets', { recursive: true }); } catch (e) {}
});
await page3.goto(url, { waitUntil: 'load', timeout: 30000 });
await page3.waitForTimeout(2500);
check(await wizardShowing(page3) !== false, 'page3: nothing installed, the first-run wizard is up');
await page3.evaluate(() => {
  window.__gxNoReloadMarker = 'set-before-folder-install';
  window.GXByo.ingest = async function (dirHandle, opts) {
    const dir = await window.GXByo.getAssetDir(true);
    const fh = await dir.getFileHandle('INIZH.big', { create: true });
    const w = await fh.createWritable(); await w.write(new Uint8Array(64)); await w.close();
    const manifest = { schema: 1, createdAt: new Date().toISOString(),
      selection: opts.selection, skirmishOnly: !!opts.skirmishOnly,
      files: [{ name: 'INIZH.big', path: 'INIZH.big', size: 64, group: 'core' }] };
    await window.GXByoManifest.write(dir, manifest);
    return manifest;
  };
  const wctx = window.GXByoWizard.__ctx();
  wctx.dirHandle = {};
  wctx.goTo('install');
});
const folderReady = await page3.waitForFunction(() =>
  document.querySelector('#gxw-title') && document.querySelector('#gxw-title').textContent === 'Ready to play',
  null, { timeout: 15000 }).then(() => true).catch(() => false);
check(folderReady, 'page3: the install step hands over to "Ready to play"', `title now: ${await wizardShowing(page3)}`);
logs3.length = 0;
await page3.click('#gxw-next', { timeout: 5000 }).catch(() => {});
check(await bootCompleted(page3, 'INIZH.big', logs3),
  'page3: Play boots the engine in place after a folder install (run dependency released, archive mounted)');
check(await wizardShowing(page3) === false, 'page3: the wizard is gone once the game boots');
check(await page3.evaluate(() => window.__gxNoReloadMarker) === 'set-before-folder-install',
  'page3: no reload happened on the folder route (the page-scoped marker survived)');
await page3.close();

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo boot routing — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
