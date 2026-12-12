// SPDX-License-Identifier: GPL-3.0-or-later
// Navigation test for the wizard shell: the step machine, Back/Next gating, and the fact that
// run() resolves rather than leaving the caller hanging. Steps are stubbed, so this tests the
// chrome and nothing else -- content is covered by the step tests.
//
// Usage: node web-runtime/byo-wizard-nav-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8177);
const src = readFileSync(join(repo, 'web', 'byo-wizard.js'), 'utf8');

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><body><script>${src}</script>`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

await page.evaluate(() => {
  window.__log = [];
  window.__done = null;
  window.GXByoWizard.__setSteps([
    { id: 'a', title: 'Step A', render: (h) => { h.textContent = 'A'; }, canAdvance: () => true },
    { id: 'b', title: 'Step B', render: (h) => { h.textContent = 'B'; },
      canAdvance: (ctx) => ctx.unlocked === true,
      onEnter: () => window.__log.push('enter-b') },
    { id: 'c', title: 'Step C', render: (h) => { h.textContent = 'C'; }, canAdvance: () => true },
  ]);
  window.GXByoWizard.run({ mode: 'first-run' }).then(r => { window.__done = r; });
});

const at = () => page.evaluate(() => document.querySelector('#gxw-title').textContent);
const nextDisabled = () => page.evaluate(() => document.querySelector('#gxw-next').disabled);

check(await at() === 'Step A', 'starts on the first step');
check(await page.evaluate(() => !document.querySelector('#gxw-back') ||
  document.querySelector('#gxw-back').hidden), 'Back is hidden on the first step');

await page.click('#gxw-next');
check(await at() === 'Step B', 'Next advances');
check(await page.evaluate(() => window.__log.includes('enter-b')), 'onEnter fires for the step entered');
check(await nextDisabled() === true, 'Next is disabled while canAdvance is false');

await page.evaluate(() => { window.GXByoWizard.__ctx().unlocked = true; window.GXByoWizard.__refresh(); });
check(await nextDisabled() === false, 'Next enables when canAdvance turns true');

await page.click('#gxw-back');
check(await at() === 'Step A', 'Back returns to the previous step');

await page.click('#gxw-next');
await page.click('#gxw-next');
check(await at() === 'Step C', 'reaches the last step');

// --- a second run() while one is live must not stack a second overlay ---
// GXByo.openManage() is the only route to the Manage screen today (no in-game entry point yet),
// so it gets typed into the console -- including while the first-run wizard is still up. That is
// a second run(). Unguarded it appended a second #gxw-root, and the machine then drove two at
// once: refresh() reaches title/crumb/Back/Next via document.getElementById, which returns the
// FIRST root, while `host` is a closure variable holding the SECOND. One overlay showed the new
// title over a body it never re-rendered, with another stacked on top.
const reentry = await page.evaluate(async () => {
  const before = document.querySelector('#gxw-title').textContent;
  const r = await window.GXByoWizard.run({ mode: 'manage' });
  return { roots: document.querySelectorAll('#gxw-root').length, action: r && r.action,
    title: document.querySelector('#gxw-title').textContent, before };
});
check(reentry.roots === 1, 're-entering run() does not stack a second overlay');
check(reentry.action === 'cancelled', 'the refused run() still resolves, with action "cancelled"');
check(reentry.title === reentry.before, 'the live wizard is left on the step it was on');

await page.evaluate(() => window.GXByoWizard.__finish({ action: 'installed' }));
const done = await page.evaluate(() => window.__done);
check(done && done.action === 'installed', 'run() resolves with the finishing action');
check(await page.evaluate(() => !document.querySelector('#gxw-root')), 'the overlay is removed on finish');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: wizard nav — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
