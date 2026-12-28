// SPDX-License-Identifier: GPL-3.0-or-later
// Importing the game where showDirectoryPicker() does not exist: Firefox (and Safari, untested).
// The real wizard and importer run in Firefox, and in Chromium with the picker API removed, on a
// fake install (scripts/make-fake-zh.mjs): cancel, import, a boot-style verify, and a repair that
// copies only the lost file. No engine; new-visitor-test.mjs plays the whole thing with real data.
//
// Usage: node web-runtime/byo-folder-input-test.mjs
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8187);
const tmp = mkdtempSync(join(tmpdir(), 'gx-fake-'));
const fake = join(tmp, 'Zero Hour');
execFileSync('node', [join(repo, 'scripts', 'make-fake-zh.mjs'), '--out', fake, '--force'], { stdio: 'ignore' });

const src = ['byo-groups.js', 'byo-manifest.js', 'byo-handle.js', 'byo-wizard.js', 'byo-wizard-steps.js', 'byo-assets.js']
  .map((f) => readFileSync(join(repo, 'web', f), 'utf8'));
const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
  s.end(`<!doctype html><body><script>var Module={preRun:[]};</script>${src.map((t) => `<script>${t}</script>`).join('')}`);
});
await new Promise((r) => srv.listen(PORT, '127.0.0.1', r));

const failures = [];
for (const [name, type] of [['firefox', firefox], ['chromium', chromium]]) {
  const check = (ok, msg, extra) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}: ${msg}${!ok && extra ? '  -> ' + extra : ''}`); if (!ok) failures.push(`${name}: ${msg}`); };
  const profile = mkdtempSync(join(tmp, 'profile-'));      // a normal profile: Firefox has no OPFS in private windows
  const ctx = await type.launchPersistentContext(profile, { headless: true });
  try {
    await ctx.addInitScript(() => { delete window.showDirectoryPicker; delete window.showOpenFilePicker; });
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${PORT}/`);
    const title = () => page.evaluate(() => document.querySelector('#gxw-title')?.textContent);
    const at = (t) => page.waitForFunction((x) => document.querySelector('#gxw-title')?.textContent === x, t, { timeout: 20000 }).then(() => true, () => false);
    const run = (opts, flow) => page.evaluate(([o, f]) => { window.__result = null; GXByoWizard.setFlow(f); GXByoWizard.run(o).then((r) => { window.__result = r; }); }, [opts, flow]);
    const next = () => page.click('#gxw-next', { timeout: 10000 });
    const pick = async (sel) => { const fc = page.waitForEvent('filechooser', { timeout: 10000 }); await page.click(sel); return fc; };
    const stored = () => page.evaluate(async () => {
      const out = {}, walk = async (d, p) => { for await (const e of d.values()) { if (e.kind === 'directory') await walk(e, p + e.name + '/'); else out[p + e.name] = (await e.getFile()).size; } };
      await walk(await GXByo.getAssetDir(false), ''); return out;
    });

    await run({ mode: 'first-run' }, 'first-run');
    await next();
    await page.waitForFunction(() => document.querySelectorAll('#gxw-host li').length >= 4, null, { timeout: 10000 });
    check(await page.isEnabled('#gxw-next'), 'the browser check lets it continue', await page.innerText('#gxw-host'));
    await next();
    check(await page.isVisible('#gxw-upload-note'), 'explains the browser\'s "upload" question');

    const folderBtn = '#gxw-host button:has-text("Choose folder")';
    await pick(folderBtn);
    // Nothing chosen: some browsers say so with a cancel event, some not. Click again.
    await (await pick(folderBtn)).setFiles(fake);
    await page.waitForFunction(() => !document.querySelector('#gxw-next').disabled, null, { timeout: 15000 }).catch(() => {});
    check(await page.isEnabled('#gxw-next'), 'the folder can be chosen after a cancelled dialog, and is recognised', await page.innerText('#gxw-host'));
    check(/Found the base Generals files/.test(await page.innerText('#gxw-host')), 'files in subfolders are found');
    await next(); await next(); await next(); await next();
    check(await at('Ready to play'), 'the import finishes', `${await title()}: ${await page.innerText('#gxw-host')}`);
    await next();
    const done = await page.evaluate(async () => { const m = await GXByoManifest.read(await GXByo.getAssetDir(false));
      return { action: window.__result?.action, ok: (await GXByoManifest.verify(await GXByo.getAssetDir(false), m)).ok, handle: await GXByoHandle.load(), files: m.files.map((f) => f.path) }; });
    check(done.action === 'installed' && done.ok, 'the install verifies');
    check(done.files.includes('INIZH.big') && done.files.includes('Textures.big') && done.files.some((f) => f.startsWith('Data/Scripts/')), 'archives, base archives and loose scripts are there', done.files.join(' '));
    check(done.handle === null, 'no folder is remembered: a file list cannot be opened again later');

    // One file lost: choose the folder again, copy one file.
    const before = await stored();
    await page.evaluate(async () => { const d = await GXByo.getAssetDir(false); await d.removeEntry('MapsZH.big');
      const real = GXByo.ingest; window.__only = null; GXByo.ingest = (dir, o) => { window.__only = o.only; return real(dir, o); };
      window.__m = await GXByoManifest.read(d); window.__v = await GXByoManifest.verify(d, window.__m);
      GXByoWizard.setFlow('repair'); GXByoWizard.run({ mode: 'repair', verdict: window.__v, manifest: window.__m }).then((r) => { window.__result = r; }); });
    await page.waitForSelector('#gxw-repair-pick', { timeout: 10000 });
    await (await pick('#gxw-repair-pick')).setFiles(fake);
    check(await at('Ready to play'), 'a repair finishes after choosing the folder again', `${await title()}: ${await page.innerText('#gxw-host')}`);
    check(JSON.stringify(await page.evaluate(() => window.__only)) === '["MapsZH.big"]', 'it copies only the lost archive');
    const after = await stored(); delete before['.gx-manifest.json']; delete after['.gx-manifest.json'];
    check(JSON.stringify(Object.entries(after).sort()) === JSON.stringify(Object.entries(before).sort()), 'and the install is whole again');
  } catch (e) { check(false, 'ran to the end', String(e).split('\n')[0]); }
  await ctx.close();
}
srv.close();
rmSync(tmp, { recursive: true, force: true });              // this run's own temp folder
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo folder input -- ${failures.length} failing check(s)`);
process.exit(failures.length ? 1 : 0);
