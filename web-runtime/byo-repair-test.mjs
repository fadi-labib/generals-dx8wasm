// SPDX-License-Identifier: GPL-3.0-or-later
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

// --- C2: "Start over" after a failed repair must clear ctx.repairOnly ---
// The player is told they are reinstalling everything. If repairOnly survives the switch back to
// the first-run flow, ingest is called with `only: ['MapsZH.big']` -- one file imported, and a
// manifest MERGE (because `only` is truthy) that keeps stale entries for everything still
// missing. The next boot verifies dirty and returns to repair: a loop. Assert on the SECOND
// ingest call's options, not on ctx, because `only` is what actually reaches the import.
page = await repairPage(
  { ok: false, missing: ['MapsZH.big'], short: [], groups: ['ingame'], requiredAffected: true },
  'granted', baseManifest);
await page.evaluate(() => {
  // First ingest fails, which is what puts "Start over" on screen. Later calls succeed so the
  // second one can be inspected.
  let n = 0;
  window.GXByo.ingest = async (dir, opts) => {
    window.__ingestCalls.push({ selection: opts.selection, skirmishOnly: opts.skirmishOnly, only: opts.only });
    if (n++ === 0) throw new Error('sabotage: forced ingest failure');
    return { files: [] };
  };
});
await page.click('#gxw-repair');
await page.waitForFunction(() => /start over/i.test(document.querySelector('#gxw-host').textContent),
  null, { timeout: 5000 });
check(await page.evaluate(() => (window.__ingestCalls[0].only || []).includes('MapsZH.big')),
  'the failed repair really was scoped to the damaged file');
await page.click('#gxw-host button');                // Start over -> first-run flow, folder step
await page.waitForTimeout(200);
check(await page.evaluate(() => window.GXByoWizard.__ctx().repairOnly === null),
  '"Start over" clears ctx.repairOnly (C2)');
await page.evaluate(() => {
  const ctx = window.GXByoWizard.__ctx();
  ctx.dirHandle = {};
  ctx.goTo('install');
});
await page.waitForFunction(() => window.__ingestCalls.length > 1, null, { timeout: 5000 });
check(await page.evaluate(() => window.__ingestCalls[1].only === null),
  'the re-install after "Start over" calls ingest with only: null — a full import, not one file (C2)');
await page.close();

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo repair — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
