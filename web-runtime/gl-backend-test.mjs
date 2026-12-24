// SPDX-License-Identifier: GPL-3.0-or-later
// web/gl-backend.js: does it name the backend correctly, and does it warn ONLY when warning is
// warranted?
//
// This matters more than it looks. The hint tells a player to change a browser setting, so a false
// positive trains people to ignore it -- and AMD/Intel go through Mesa, where ANGLE-over-OpenGL is
// NOT slow. The classifier is therefore asserted per vendor, not just "does it mention OpenGL".
//
// classify() is pure, so most of this needs no GPU: the real renderer strings below were captured
// from Chrome on 2026-08-06 (docs/archive/RESULTS-2026-08-06-angle-backend.md) rather than invented.
//
// Usage: node web-runtime/gl-backend-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8188);
const src = readFileSync(join(repo, 'web', 'gl-backend.js'), 'utf8');

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><body><script>${src}</script>`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const failures = [];
const check = (ok, msg, extra) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}${!ok && extra ? '  -> ' + extra : ''}`);
  if (!ok) failures.push(msg);
};

const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

// --- classification, against strings Chrome actually produced ---
const CASES = [
  // [renderer, expected backend, expected vendor, expected slow]
  ['ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 4080 SUPER/PCIe/SSE2, OpenGL 4.5.0)',
    'opengl', 'nvidia', true],
  ['ANGLE (NVIDIA, Vulkan 1.4.312 (NVIDIA NVIDIA GeForce RTX 4080 SUPER (0x00002702)), NVIDIA)',
    'vulkan', 'nvidia', false],
  // Mesa drives ANGLE-over-GL cheaply. Warning these users would be false -- an integrated AMD part
  // beat the 4080 on exactly this backend, which is the whole point of the finding.
  ['ANGLE (AMD, AMD Radeon Graphics (radeonsi, renoir, LLVM 17.0.6), OpenGL 4.6)',
    'opengl', 'amd', false],
  ['ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)',
    'opengl', 'intel', false],
  ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
    'software', 'unknown', false],
  ['ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'metal', 'apple', false],
  ['ANGLE (NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)', 'd3d', 'nvidia', false],
];

for (const [renderer, backend, vendor, slow] of CASES) {
  const got = await page.evaluate((r) => window.GXGLBackend.classify(r), renderer);
  const label = renderer.slice(0, 52) + '…';
  check(got.backend === backend, `backend=${backend} for ${label}`, got.backend);
  check(got.vendor === vendor, `vendor=${vendor} for ${label}`, got.vendor);
  check(got.slow === slow, `slow=${slow} for ${label}`, String(got.slow));
}

// A software renderer must never be reported as the slow-ANGLE case: different problem, different
// fix, and telling that player to switch to Vulkan would send them down a dead end.
const sw = await page.evaluate(() => window.GXGLBackend.classify(
  'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)'));
check(sw.software === true && sw.slow === false,
  'a software renderer is flagged as software, not as the slow ANGLE backend');

// Missing WEBGL_debug_renderer_info -> unknown, and NO warning. Guessing here would be worse
// than silence.
const none = await page.evaluate(() => window.GXGLBackend.classify(null));
check(none.backend === 'unknown' && none.slow === false,
  'an unavailable renderer string yields unknown, and never warns');

// --- the banner itself ---
check(await page.evaluate(() => !document.getElementById('gx-gl-hint')),
  'no banner in headless chromium (its renderer is not the slow combination)');

await page.evaluate(() => window.GXGLBackend.__banner({ backend: 'opengl', vendor: 'nvidia', slow: true }));
const banner = await page.evaluate(() => {
  const el = document.getElementById('gx-gl-hint');
  return el ? { text: el.textContent, imgs: el.querySelectorAll('img').length } : null;
});
check(!!banner, 'the banner renders when asked');
check(/chrome:\/\/flags\/#use-angle/.test(banner?.text || ''),
  'the banner names the exact flag to change');
check(/vulkan/i.test(banner?.text || ''), 'the banner names the backend to switch to');
// `\bms\b`, not `ms\b`: the latter matches the "ms" inside ordinary words -- "performs", "forms",
// "items", "problems" -- so it failed on copy that contained no unit at all. Intent is unchanged
// (no harness units in player-facing text); this only stops it firing on English.
check(!/frame\.client|\bms\b/.test(banner?.text || ''),
  'the banner speaks to a player, not in harness units');

// NO PERFORMANCE MULTIPLIER. This is a regression guard on a specific mistake, not style policing.
// The banner used to promise OpenGL cost "about 2x the frame rate" -- measured, true when written
// (AB-04), and made FALSE by the fix that removed the cause: with GLBuffer::Unlock honouring the
// locked range the two backends measure within 1.06x of each other. A number baked into UI is a
// claim with no owner; it cannot notice its own premise was deleted, and this one shipped to players
// as an instruction for however long it took someone to re-measure. So the copy is allowed to name
// the backends and the flag, and is not allowed to quantify the difference.
// The `x` alternative needs the \b (so "4x4" is not a multiplier); `×` and `&times;` must NOT have
// one, because a word boundary never follows a non-word character -- an earlier spelling of this
// check used a single trailing \b for all three and therefore missed "2×", which is the exact
// string it exists to catch. Verified against both spellings before being trusted.
check(!/\d\s*(?:&times;|×)|\d\s*x\b/i.test(banner?.text || ''),
  'the banner carries no performance multiplier — that claim expired once already (AB-16)');

await page.evaluate(() => window.GXGLBackend.__banner({ backend: 'opengl', vendor: 'nvidia', slow: true }));
check(await page.evaluate(() => document.querySelectorAll('#gx-gl-hint').length) === 1,
  'calling it twice does not stack a second banner');

// --- the banner must not eat clicks meant for the game -------------------------------------
// This sits over a full-window canvas and the ENGINE'S OWN UI is drawn inside it, so an overlay
// that accepts pointer events swallows gameplay clicks. It did: the first CI_HEAVY run to reach
// the capture gates failed options-roundtrip-test because the banner covered the Options screen's
// ACCEPT button. Asserted via elementFromPoint (what the browser would actually hit) rather than
// by reading the style string, so it tests the behaviour and not the spelling.
const hit = await page.evaluate(() => {
  const canvas = document.createElement('div');
  canvas.id = 'fake-canvas';
  canvas.style.cssText = 'position:fixed;inset:0;z-index:1';
  document.body.appendChild(canvas);
  const el = document.getElementById('gx-gl-hint');
  const r = el.getBoundingClientRect();
  const mid = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  const btn = el.querySelector('button').getBoundingClientRect();
  const onBtn = document.elementFromPoint(btn.left + btn.width / 2, btn.top + btn.height / 2);
  return { overBanner: mid && mid.id, overButton: onBtn && onBtn.tagName };
});
check(hit.overBanner === 'fake-canvas',
  'a click over the banner body reaches the game underneath, not the banner', hit.overBanner);
check(hit.overButton === 'BUTTON',
  'but the Dismiss button itself is still clickable', hit.overButton);

// --- and the one clickable part must not sit on the game's buttons -------------------------
// The engine draws its own buttons along the BOTTOM of the canvas: the skirmish lobby's PLAY GAME /
// BACK TO MAIN MENU row and the in-match command bar. A banner anchored at the bottom put its
// Dismiss button exactly over BACK TO MAIN MENU at 1280x800 (found 2026-09-03 by
// player-name-default-test.mjs: the Back click dismissed the banner instead). Nothing of the game
// that takes clicks lives along the top edge (the main menu's logo and the lobby's column headers
// only), so the banner belongs there: its whole box, Dismiss included, must stay within the top
// third of the viewport.
const place = await page.evaluate(() => {
  const r = document.getElementById('gx-gl-hint').getBoundingClientRect();
  return { top: Math.round(r.top), bottom: Math.round(r.bottom), limit: Math.round(innerHeight / 3) };
});
check(place.bottom <= place.limit,
  `the banner (Dismiss included) stays in the top third of the viewport, clear of the game's bottom buttons (bottom ${place.bottom} <= ${place.limit})`,
  JSON.stringify(place));

await page.evaluate(() => document.querySelector('#gx-gl-hint button').click());
check(await page.evaluate(() => !document.getElementById('gx-gl-hint')), 'Dismiss removes it');
check(await page.evaluate(() => localStorage.getItem('gx-gl-hint-dismissed')) === '1',
  'Dismiss is remembered, so it does not nag every launch');

await page.close();
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: gl backend — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
