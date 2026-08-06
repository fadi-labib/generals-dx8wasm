// SPDX-License-Identifier: GPL-3.0-only
// The repair screen: what the player is offered when the boot check finds drift. Three branches
// matter and all three are forced here -- required data missing (repair or reinstall, no
// play-anyway), optional data missing (play-anyway allowed), and the folder no longer reachable
// (full wizard only).
//
// Two carried findings from earlier tasks are exercised here too, not just the three branches:
//   (a) a repair must not silently flip a skirmish-only player back to the full game -- ingest()
//       writes manifest.selection/skirmishOnly from the CALL's options, so the repair step must
//       seed ctx.selection/ctx.skirmishOnly from the existing manifest before install runs;
//   (b) install passes `only: ctx.repairOnly || null` to ingest, but only the repair button sets
//       ctx.repairOnly -- so a test must prove that value actually reaches ingest's options, not
//       just that it lands on ctx.
//
// Usage: node web-runtime/byo-repair-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8179);
const files = ['byo-groups.js', 'byo-wizard.js', 'byo-wizard-steps.js']
  .map(f => readFileSync(join(repo, 'web', f), 'utf8'));

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><body>${files.map(f => `<script>${f}</script>`).join('')}`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

async function repairPage(verdict, perm, manifest) {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.evaluate(({ verdict, perm, manifest }) => {
    window.__result = null;
    window.__ingestCalls = [];
    window.GXByo = {
      ingest: async (dir, opts) => {
        window.__ingestCalls.push({ selection: opts.selection, skirmishOnly: opts.skirmishOnly, only: opts.only });
        return { files: [], selection: opts.selection, skirmishOnly: !!opts.skirmishOnly };
      },
      probeCapabilities: async () => ({})
    };
    window.GXByoHandle = {
      load: async () => (perm === 'gone' ? null : { name: 'fake' }),
      permission: async () => perm,
      request: async () => perm !== 'denied'
    };
    window.GXByoWizard.__setSteps(window.GXByoSteps.REPAIR);
    window.GXByoWizard.run({ mode: 'repair', verdict, manifest }).then(r => { window.__result = r; });
  }, { verdict, perm, manifest });
  await page.waitForTimeout(200);
  return page;
}

const baseManifest = { files: [
  { name: 'MapsZH.big', size: 100, group: 'ingame' },
  { name: 'SpeechEnglishZH.big', size: 200, group: 'speech' }
] };

// --- optional group missing, folder still reachable ---
let page = await repairPage(
  { ok: false, missing: ['SpeechEnglishZH.big'], short: [], groups: ['speech'], requiredAffected: false },
  'granted', baseManifest);
let text = await page.textContent('#gxw-host');
check(/SpeechEnglishZH\.big/.test(text), 'names the file that is missing');
check(/repair/i.test(text), 'offers a repair');
check(await page.evaluate(() => !!document.querySelector('#gxw-play-without')),
  'offers play-without when only optional groups are affected');
await page.click('#gxw-play-without');
let result = await page.evaluate(() => window.__result);
check(result && result.action === 'played-without', 'play-without resolves with that action');
await page.close();

// --- required group missing ---
page = await repairPage(
  { ok: false, missing: ['MapsZH.big'], short: [], groups: ['ingame'], requiredAffected: true },
  'granted', baseManifest);
check(await page.evaluate(() => !document.querySelector('#gxw-play-without')),
  'does NOT offer play-without when required data is missing');
check(await page.evaluate(() => !!document.querySelector('#gxw-repair')), 'still offers repair');
await page.click('#gxw-repair');
await page.waitForTimeout(200);
check(await page.evaluate(() => (window.GXByoWizard.__ctx().repairOnly || []).includes('MapsZH.big')),
  'repair passes only the damaged files to the install step');
// Finding (b): repairOnly must actually reach ingest's `only` option, not just sit on ctx.
check(await page.evaluate(() => {
  const c = window.__ingestCalls[0];
  return !!c && Array.isArray(c.only) && c.only.includes('MapsZH.big');
}), 'install calls ingest with only: the repaired file names (finding b, previously unexercised)');
await page.close();

// --- folder no longer reachable ---
page = await repairPage(
  { ok: false, missing: ['MapsZH.big'], short: [], groups: ['ingame'], requiredAffected: true },
  'gone', baseManifest);
text = await page.textContent('#gxw-host');
check(await page.evaluate(() => !document.querySelector('#gxw-repair')),
  'no repair button when the folder can no longer be reached');
check(/choose|folder|again/i.test(text), 'directs the player to pick the folder again');
await page.close();

// --- finding (a): a repair must not flip a skirmish-only player back to the full game ---
page = await repairPage(
  { ok: false, missing: ['MapsZH.big'], short: [], groups: ['ingame'], requiredAffected: true },
  'granted',
  { skirmishOnly: true, selection: { music: false, speech: false }, files: baseManifest.files });
check(await page.evaluate(() => window.GXByoWizard.__ctx().skirmishOnly) === true,
  'onEnter seeds ctx.skirmishOnly from the existing manifest, not the ctx default');
await page.click('#gxw-repair');
await page.waitForTimeout(200);
check(await page.evaluate(() => {
  const c = window.__ingestCalls[0];
  return !!c && c.skirmishOnly === true;
}), 'a repair preserves a manifest whose skirmishOnly is true (finding a)');
check(await page.evaluate(() => {
  const c = window.__ingestCalls[0];
  return !!c && c.selection && c.selection.music === false && c.selection.speech === false;
}), 'a repair preserves the existing manifest selection rather than the ctx default');
await page.close();

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo repair — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
