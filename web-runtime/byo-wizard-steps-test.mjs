// SPDX-License-Identifier: GPL-3.0-or-later
// Content tests for wizard steps 0-2. probeCapabilities and scanFolder are stubbed so each
// branch can be forced -- the point is what the screen SAYS and whether it lets the player past,
// not whether the real probe works (byo-probe-test covers that).
//
// The copy assertions are deliberate: D3 forbids claiming offline play, and a wizard that
// promises it would be a licence-adjacent lie about where the player's data goes.
//
// Usage: node web-runtime/byo-wizard-steps-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8178);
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

async function fresh(caps) {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.evaluate((c) => {
    window.GXByo = {
      probeCapabilities: async () => c,
      scanFolder: async () => ({
        groups: {
          core: { id: 'core', label: 'Core and UI', required: true, found: ['INIZH.big'], missing: [], bytes: 345 * 1048576 },
          ingame: { id: 'ingame', label: 'Maps and models', required: true, found: ['MapsZH.big'], missing: [], bytes: 822 * 1048576 },
          music: { id: 'music', label: 'Music and sound effects', required: false, found: ['AudioZH.big'], missing: [], bytes: 512 * 1048576 },
          speech: { id: 'speech', label: 'Voices', required: false, found: ['SpeechZH.big'], missing: [], bytes: 544 * 1048576 }
        },
        hasBase: true,
        totalRequiredBytes: (345 + 822) * 1048576
      }),
      ingest: async () => ({ files: [] })
    };
    window.GXByoWizard.run({ mode: 'first-run' });
  }, caps);
  return page;
}

const GOOD = { picker: true, secure: true, isolated: true, sharedMemory: true,
  quotaBytes: 6 * 1073741824, usageBytes: 0, freeBytes: 6 * 1073741824,
  opfsReads: true, blocking: null };

// --- step 0: welcome ---
let page = await fresh(GOOD);
let text = await page.textContent('#gxw-host');
check(/never (be )?uploaded|stay on this|never leave/i.test(text), 'welcome says the files are not uploaded');
check(!/offline/i.test(text), 'welcome does NOT claim offline play (spec D3)');

// --- step 1: compatible ---
await page.click('#gxw-next');
text = await page.textContent('#gxw-host');
check(/storage/i.test(text), 'compatibility reports storage');
check(await page.evaluate(() => !document.querySelector('#gxw-next').disabled),
  'a capable browser can advance past compatibility');
await page.close();

// --- step 1: blocked browser ---
page = await fresh({ ...GOOD, picker: false, opfsReads: false,
  blocking: 'This browser cannot open a folder picker. Use Chrome or Edge on a computer.' });
await page.click('#gxw-next');
text = await page.textContent('#gxw-host');
check(/Chrome or Edge/i.test(text), 'a blocked browser is told exactly why');
check(await page.evaluate(() => document.querySelector('#gxw-next').disabled),
  'a blocked browser CANNOT advance');
await page.close();

// --- step 1: isolation fallback is disclosed, not hidden ---
page = await fresh({ ...GOOD, isolated: false, sharedMemory: false, opfsReads: false });
await page.click('#gxw-next');
text = await page.textContent('#gxw-host');
check(/memory/i.test(text), 'the in-memory fallback is disclosed when on-demand reads are unavailable');
check(await page.evaluate(() => !document.querySelector('#gxw-next').disabled),
  'the fallback is a warning, not a block');
await page.close();

// --- step 1: ?opfs=0 must not promise a disk-resident install (I5) ---
// The probe only answers "could this browser do on-demand reads". Loading with ?opfs=0 opts out
// of them anyway, and the row is the one place the wizard makes the promise the whole D1 framing
// rests on -- so it has to reflect what THIS page load will actually do, not what it could.
page = await fresh(GOOD);
await page.click('#gxw-next');
text = await page.textContent('#gxw-host');
check(/can stay on disk/i.test(text), 'a capable, opted-in page does promise on-disk reads');
await page.evaluate(() => {
  window.GXByo.opfsRequested = () => false;          // as if the URL carried ?opfs=0
  window.GXByoWizard.__refresh();
});
text = await page.textContent('#gxw-host');
check(!/can stay on disk/i.test(text) && /memory/i.test(text),
  '?opfs=0 says the data is held in memory instead of claiming it stays on disk (I5)');
check(await page.evaluate(() => !document.querySelector('#gxw-next').disabled),
  '?opfs=0 is still not a block');
await page.close();

// --- step 2: after a scan ---
page = await fresh(GOOD);
await page.click('#gxw-next');
await page.click('#gxw-next');
check(await page.evaluate(() => document.querySelector('#gxw-next').disabled),
  'the folder step cannot be passed before a folder is chosen');
await page.evaluate(async () => {
  const ctx = window.GXByoWizard.__ctx();
  ctx.dirHandle = {};
  ctx.scan = await window.GXByo.scanFolder();
  window.GXByoWizard.__refresh();
});
text = await page.textContent('#gxw-host');
check(/Core and UI/.test(text), 'the folder step lists what it found, by group');
check(/Generals/i.test(text), 'the folder step reports the base-game folder');
check(await page.evaluate(() => !document.querySelector('#gxw-next').disabled),
  'a successful scan unlocks Next');
await page.close();

// --- steps 3-5 ---
page = await fresh(GOOD);
await page.click('#gxw-next');                       // -> compat
await page.click('#gxw-next');                       // -> folder
await page.evaluate(async () => {
  const ctx = window.GXByoWizard.__ctx();
  ctx.dirHandle = {};
  ctx.scan = await window.GXByo.scanFolder();
  window.GXByoWizard.__refresh();
});
await page.click('#gxw-next');                       // -> content

text = await page.textContent('#gxw-host');
check(/1\.1[0-9] GB|1\.[0-9]+ GB/.test(text), 'the content step shows a size per preset');
check(/Customise/i.test(text), 'the content step offers a customise disclosure');

const totalFor = async (preset) => {
  await page.click(`#gxw-preset-${preset}`);
  return page.evaluate(() => document.querySelector('#gxw-total').textContent);
};
const tSkirmish = await totalFor('skirmish');
const tFull = await totalFor('full');
check(tSkirmish !== tFull, 'choosing a different preset changes the total');
check(parseFloat(tFull) > parseFloat(tSkirmish), 'full is larger than skirmish');

await page.click('#gxw-customise');
await page.click('#gxw-group-speech');
check(await page.evaluate(() => document.querySelector('#gxw-total').textContent) !== tFull,
  'toggling a group updates the running total');

// Quota: a selection larger than free space must block.
await page.evaluate(() => {
  window.GXByoWizard.__ctx().caps.freeBytes = 100 * 1048576;
  window.GXByoWizard.__refresh();
});
text = await page.textContent('#gxw-host');
check(/not enough|too large|free/i.test(text), 'an over-quota selection is called out');
check(await page.evaluate(() => document.querySelector('#gxw-next').disabled),
  'an over-quota selection cannot advance');

await page.evaluate(() => {
  window.GXByoWizard.__ctx().caps.freeBytes = 6 * 1073741824;
  window.GXByoWizard.__refresh();
});
await page.click('#gxw-next');                       // -> mode
text = await page.textContent('#gxw-host');
check(/does not change/i.test(text) && /size/i.test(text),
  'the mode step states that the choice does not change the size (spec D2)');
await page.click('#gxw-mode-skirmish');
check(await page.evaluate(() => window.GXByoWizard.__ctx().skirmishOnly) === true,
  'choosing skirmish-only records it on the context');

await page.click('#gxw-next');                       // -> review
text = await page.textContent('#gxw-host');
check(/GB/.test(text), 'the review shows the total size');
check(/nothing|never/i.test(text), 'the review restates that nothing is uploaded');
check(!/offline/i.test(text), 'the review does NOT claim offline play (spec D3)');
check(await page.evaluate(() => document.querySelector('#gxw-next').textContent) === 'Install',
  'the review\'s action button says Install');
await page.close();

// --- the optional videos ---
// The fixtures above have no movies: nothing about videos may show in that import.
async function atContent(caps, movieBytes) {
  const p = await fresh(caps);
  const shown = await p.evaluate(async (bytes) => {
    const ctx = window.GXByoWizard.__ctx();
    ctx.dirHandle = {}; ctx.caps = await window.GXByo.probeCapabilities();
    ctx.scan = await window.GXByo.scanFolder();
    if (bytes !== null) ctx.scan.groups.movies = { id: 'movies', label: 'Videos', required: false,
      found: bytes ? ['EA_LOGO.bik', 'VS_small.bik'] : [], missing: [], bytes };
    ctx.goTo('folder');
    const folder = document.querySelector('#gxw-host').textContent;
    ctx.goTo('content');
    return folder;
  }, movieBytes);
  return { p, folder: shown };
}
const total = (p) => p.textContent('#gxw-total');
const hostText = (p) => p.textContent('#gxw-host');
{
  const { p, folder } = await atContent(GOOD, 0);
  let all = folder + await hostText(p);
  await p.click('#gxw-next'); await p.click('#gxw-next'); all += await hostText(p);
  check(!/video/i.test(all), 'a folder without movies: no screen of the import mentions videos');
  await p.close();
}
{
  const { p, folder } = await atContent(GOOD, 512 * 1048576);
  check(/Videos/.test(folder) && /512 MB/.test(folder), 'the folder step lists the videos it found');
  check(await p.isChecked('#gxw-group-movies') === false, 'videos are off by default');
  check(/\+ 512 MB/.test(await hostText(p)), 'the size the videos add comes from the scanned folder');
  const off = await total(p);
  await p.click('#gxw-group-movies');
  check(Math.abs(parseFloat(await total(p)) - parseFloat(off) - 0.5) < 0.011, 'choosing videos adds their size to the total');
  check(!await p.$('#gxw-movies-ram'), 'no memory warning when files are read from disk on demand');
  await p.click('#gxw-preset-skirmish');
  check(await p.isChecked('#gxw-group-movies'), 'changing the preset keeps the videos choice');
  await p.evaluate(() => { window.GXByo.opfsRequested = () => false; window.GXByoWizard.__refresh(); });
  check(/512 MB more memory/.test(await p.textContent('#gxw-movies-ram')), 'the in-memory fallback says how much memory videos take');
  await p.click('#gxw-next'); await p.click('#gxw-next');
  check(/Videosincluded/.test(await hostText(p)), 'the review lists the videos');
  await p.evaluate(() => { window.GXByoWizard.__ctx().skirmishOnly = true; window.GXByoWizard.__refresh(); });
  check(/never plays them/.test(await hostText(p)), 'the review says Skirmish only never plays videos');
  const sel = await p.evaluate(async () => {
    let got; window.GXByo.ingest = async (d, o) => { got = o.selection; return { files: [{ name: 'EA_LOGO.bik', group: 'movies' }] }; };
    window.GXByoWizard.__ctx().goTo('install'); await new Promise(r => setTimeout(r, 100)); return got;
  });
  check(sel.movies === true && sel.music === true && sel.speech === false, 'the choice reaches the import');
  check(/1 video could not be read/.test(await hostText(p)), 'the last step says when a video was skipped');
  // "Change what is installed" carries the videos over; this folder has none.
  await p.evaluate(() => { const c = window.GXByoWizard.__ctx(); delete c.scan.groups.movies; c.selection.movies = true; c.skirmishOnly = false; c.goTo('review'); });
  check(await p.isVisible('#gxw-movies-gone') && /Videoswill be removed/.test(await hostText(p)), 'the review warns that installed videos will be removed');
  // What is stored already is replaced, so it counts as room.
  const room = await p.evaluate(() => { const c = window.GXByoWizard.__ctx(); c.caps.freeBytes = 1; c.goTo('content');
    const next = () => document.getElementById('gxw-next').disabled;
    window.GXByoWizard.__refresh(); const without = next(); c.installedBytes = 1e12; window.GXByoWizard.__refresh(); return [without, next()]; });
  check(room[0] === true && room[1] === false, 'files that are installed already count as free space: ' + room);
  await p.close();
}

// --- the content step reached WITHOUT compat having run (C1) ---
// Manage's "Change what is installed" and "Start over" after a failed repair both switch to the
// first-run flow and jump straight to 'folder', so 'compat' -- the only thing that used to fill
// ctx.caps -- never runs. The content step then read caps as null: the quota line said
// "0.00 GB free" and canAdvance returned false forever, dead-ending the flow (and, on the repair
// path, parking the engine behind a run dependency that could never be released).
page = await fresh(GOOD);
// capsAtEnter is read in the SAME synchronous turn as goTo, before the probe's .then can run --
// a separate round-trip would always find caps already filled and the precondition would assert
// nothing.
const capsAtEnter = await page.evaluate(async () => {
  const ctx = window.GXByoWizard.__ctx();
  ctx.caps = null;                                   // as if compat had been skipped
  ctx.dirHandle = {};
  ctx.scan = await window.GXByo.scanFolder();
  ctx.goTo('content');
  return ctx.caps;
});
check(capsAtEnter === null, 'the content step is entered with no capabilities probed yet');
await page.waitForFunction(() => window.GXByoWizard.__ctx().caps !== null, null, { timeout: 5000 })
  .catch(() => {});
text = await page.textContent('#gxw-host');
check(/of 6\.00 GB free/.test(text),
  'the content step probes capabilities itself and shows the real free space, not 0.00 GB (C1)');
check(await page.evaluate(() => !document.querySelector('#gxw-next').disabled),
  'Next is enabled on the content step even though compat never ran (C1)');
await page.close();

// --- steps 6-7: installing and ready ---
// Progress is driven from a stub, never from a real copy -- racing a real OPFS write would make
// this test flaky and would not let us assert an exact 50% mid-copy.
async function freshBare(caps) {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.evaluate((c) => {
    window.GXByo = {
      probeCapabilities: async () => c,
      scanFolder: async () => ({
        groups: {
          core: { id: 'core', label: 'Core and UI', required: true, found: ['INIZH.big'], missing: [], bytes: 345 * 1048576 },
          ingame: { id: 'ingame', label: 'Maps and models', required: true, found: ['MapsZH.big'], missing: [], bytes: 822 * 1048576 },
          music: { id: 'music', label: 'Music and sound effects', required: false, found: ['AudioZH.big'], missing: [], bytes: 512 * 1048576 },
          speech: { id: 'speech', label: 'Voices', required: false, found: ['SpeechZH.big'], missing: [], bytes: 544 * 1048576 }
        },
        hasBase: true,
        totalRequiredBytes: (345 + 822) * 1048576
      })
    };
  }, caps);
  return page;
}

page = await freshBare(GOOD);
await page.evaluate(() => {
  // Stub ingest so progress/status can be driven deterministically from the test instead of
  // racing a real copy.
  window.__resolveIngest = null;
  window.GXByo.ingest = (dir, opts) => new Promise((res) => {
    window.__tickIngest = (f, t) => opts.onProgress(f, t);
    window.__statusIngest = (s) => opts.onStatus(s);
    window.__resolveIngest = () => res({ files: [{ name: 'INIZH.big' }] });
  });
});
await page.evaluate(() => {
  window.__result = null;
  window.GXByoWizard.run({ mode: 'first-run' }).then(r => { window.__result = r; });
});
await page.evaluate(async () => {
  const ctx = window.GXByoWizard.__ctx();
  ctx.dirHandle = {};
  ctx.scan = await window.GXByo.scanFolder();
  ctx.caps = { freeBytes: 6 * 1073741824, opfsReads: true, blocking: null, quotaBytes: 6 * 1073741824 };
  ctx.goTo('install');
});

check(await page.evaluate(() => !!document.querySelector('#gxw-bar')), 'the install step shows a progress bar');
check(await page.evaluate(() => document.querySelector('#gxw-next').hidden ||
  document.querySelector('#gxw-next').disabled), 'Next is unavailable while installing');
check(await page.evaluate(() => document.querySelector('#gxw-back').hidden),
  'Back is unavailable while installing');

await page.evaluate(() => window.__statusIngest('Copying INIZH.big (1/22)'));
check(/INIZH/.test(await page.textContent('#gxw-host')), 'the current file is named');

await page.evaluate(() => window.__tickIngest(0.5, '1.00 of 2.00 GB'));
const width = await page.evaluate(() => document.querySelector('#gxw-fill').style.width);
check(width === '50%', 'the progress bar reflects the reported fraction');
check(/do not close|keep this tab/i.test(await page.textContent('#gxw-host')),
  'the install step warns against closing the tab');

await page.evaluate(() => window.__resolveIngest());
await page.waitForFunction(() => document.querySelector('#gxw-title').textContent.match(/ready|done/i));
text = await page.textContent('#gxw-host');
check(/this PC|this computer/i.test(text), 'the ready step says where the data went');
check(!/offline/i.test(text), 'the ready step does NOT claim offline play (spec D3)');

await page.click('#gxw-next');
const result = await page.evaluate(() => window.__result);
check(result && result.action === 'installed', 'finishing resolves run() with action "installed"');
await page.close();

// --- a package import cannot be started twice, and nothing late may touch a closed wizard (#57) ---
// The buttons used to stay live during a package import that showed no progress, so an impatient
// player clicked again and got several imports of the same files at once. The first one to finish
// led to Play and closed the wizard; each later one then threw "Cannot set properties of null".
async function packagePage() {
  const p = await fresh(GOOD);
  p.errors = [];
  p.on('pageerror', e => p.errors.push(e.message));
  await p.evaluate(() => {
    window.__jobs = []; window.__pickers = 0;
    window.showOpenFilePicker = async () => { window.__pickers++; return [{ getFile: async () => new File(['x'], 'z.gxpkg') }]; };
    window.GXByo.ingestPackage = (f, o) => new Promise((ok, no) => window.__jobs.push({ ok, no, o }));
    window.__man = { files: [{}], selection: { music: true, speech: true }, skirmishOnly: false };
  });
  await p.click('#gxw-next'); await p.click('#gxw-next');
  return p;
}
const settle = p => p.evaluate(() => new Promise(r => setTimeout(r, 50)));
const clickPkg = p => p.evaluate(() =>
  [...document.querySelectorAll('#gxw-host button')].find(b => /gxpkg/.test(b.textContent)).click());

page = await packagePage();
for (let i = 0; i < 4; i++) { await clickPkg(page); await settle(page); }
check(await page.evaluate(() => window.__jobs.length) === 1,
  'clicking the package button four times starts ONE import (#57)');
check(await page.evaluate(() => [...document.querySelectorAll('#gxw-host button')].every(b => b.disabled)),
  'both import buttons are disabled while an import runs');
check(await page.evaluate(() => document.querySelector('#gxw-back').hidden && document.querySelector('#gxw-next').disabled),
  'Back and Next are unavailable while a package imports');
await page.evaluate(() => window.__jobs[0].o.onProgress(0.5, '1.00 of 2.00 GB'));
check(/1\.00 of 2\.00 GB/.test(await page.textContent('#gxw-host')), 'package import progress reaches the screen');
await page.evaluate(() => window.__jobs[0].ok(window.__man)); await settle(page);
check(/ready/i.test(await page.textContent('#gxw-title')), 'the import then lands on the ready step');
await page.click('#gxw-next');
await page.evaluate(() => window.__jobs.slice(1).forEach(j => j.ok(window.__man))); await settle(page);
check(page.errors.length === 0, `no unhandled error after the wizard closed (got ${JSON.stringify(page.errors)})`);
await page.close();

// Two clicks before the picker has even answered.
page = await packagePage();
await page.evaluate(() => { const b = [...document.querySelectorAll('#gxw-host button')].find(x => /gxpkg/.test(x.textContent)); b.click(); b.click(); });
await settle(page);
check(await page.evaluate(() => window.__pickers) === 1, 'a double click opens ONE file picker');
// A failure is shown, and the player can try again.
await page.evaluate(() => window.__jobs[0].no(new Error('disk is full'))); await settle(page);
check(/disk is full/.test(await page.textContent('#gxw-host')), 'a failed package import shows the real error');
await clickPkg(page); await settle(page);
check(await page.evaluate(() => window.__jobs.length) === 2, 'a failed import can be retried');
await page.close();

// Whatever finishes late, success or failure, a closed wizard ignores it -- and so does the NEXT
// wizard, which must not be driven by a callback that belongs to the previous one.
for (const how of ['ok', 'no']) {
  page = await packagePage();
  await clickPkg(page); await settle(page);
  await page.evaluate(() => { window.GXByoWizard.__finish({ action: 'cancelled' }); });
  await page.evaluate(h => window.__jobs[0][h](h === 'ok' ? window.__man : new Error('late')), how); await settle(page);
  check(page.errors.length === 0, `a late import (${how}) after closing throws nothing`);
  await page.close();
}
page = await packagePage();
await clickPkg(page); await settle(page);
await page.evaluate(() => {
  window.GXByoWizard.__finish({ action: 'cancelled' });
  window.GXByoWizard.run({ mode: 'first-run' });
  window.__jobs[0].ok(window.__man);
}); await settle(page);
check(!/ready/i.test(await page.textContent('#gxw-title')), 'a late import cannot navigate a newer wizard');
await page.close();

// --- filenames from the player's folder must not be able to inject ---
// byo-wizard-steps.js renders through innerHTML so its own copy can carry <b>/<code>. Every
// value that did NOT come from that file is therefore escaped. This is not theoretical: the
// install status line is assembled in byo-assets.js as 'Copying ' + <filename>, and the repair
// screen lists filenames straight from the verdict -- all of them attacker-chosen if the player
// was handed a prepared folder. Verified by sabotage: deleting the esc() call makes this fail
// with window.__pwned === 1 and a real <img> in the DOM.
const EVIL = '<img src=x onerror="window.__pwned=1">';
page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);
const xss = await page.evaluate(async (evil) => {
  window.__pwned = 0;
  window.GXByoHandle = { load: async () => ({}), permission: async () => 'granted' };
  window.GXByo = { probeCapabilities: async () => ({ picker: 1, secure: 1, freeBytes: 9e9,
    quotaBytes: 9e9, opfsReads: 1, blocking: null }) };
  window.GXByoWizard.setFlow('repair');
  window.GXByoWizard.run({ mode: 'repair',
    verdict: { missing: [evil], short: [], groups: [], requiredAffected: false },
    manifest: { files: [], selection: {}, skirmishOnly: false } });
  await new Promise(r => setTimeout(r, 400));
  const host = document.querySelector('#gxw-host');
  return { pwned: window.__pwned, imgs: host.querySelectorAll('img').length,
    literal: host.textContent.includes(evil) };
}, EVIL);
check(xss.pwned === 0, 'a malicious filename does not execute script');
check(xss.imgs === 0, 'a malicious filename creates no element');
check(xss.literal, 'the malicious filename is shown to the player as plain text');
await page.close();

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: wizard steps 0-2 — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
