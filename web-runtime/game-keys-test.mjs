// SPDX-License-Identifier: GPL-3.0-or-later
// web/game-keys.js: do game keyboard shortcuts stay in the game instead of triggering the
// browser's own accelerators?
//
// The reported defect: Ctrl+1..9 assigns a control group in Generals, and in Chrome the same
// combo switches to tab N -- so mid-match group assignment throws the player out of the game.
// Two layers fix it and both are asserted here:
//   1. a capture-phase keydown guard that preventDefaults game combos (works windowed, for
//      every combo Chrome lets a page consume), and
//   2. fullscreen + navigator.keyboard.lock(), which captures even the reserved combos
//      (Ctrl+W/T/Tab) -- Chromium-only, which this project already requires.
//
// What a headless test CANNOT decide: whether a real windowed Chrome honours preventDefault
// for a REAL keystroke of Ctrl+1 -- synthetic input never reaches the browser's accelerator
// table, so that check lives in docs/MANUAL-TESTS.md. This gate asserts the page-side
// behaviour: the right events are prevented, the wrong ones are left alone, propagation is
// never stopped (SDL listens on the same events), and the lock wiring fires on the right
// transitions.
//
// Usage: node web-runtime/game-keys-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8187);
const src = readFileSync(join(repo, 'web', 'game-keys.js'), 'utf8');

// The page mirrors the real one where it matters: a focusable canvas, the #mpbar chrome the
// fullscreen button mounts into, and a text input (the MP room-key field) that must keep
// normal editing behaviour.
const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><body>
<canvas id="canvas" tabindex="0"></canvas>
<div id="mpbar"><button id="mptoggle">MP</button></div>
<input id="field">
<script>${src}</script>`);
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

// --- the predicate, pure -------------------------------------------------------------------
// Each case names the browser default the combo would otherwise trigger.
const PRED = [
  // [descr, spec, expected]
  ['Ctrl+1 (Chrome: switch to tab 1) is captured',
    { key: '1', code: 'Digit1', ctrlKey: true }, true],
  ['Ctrl+9 (Chrome: last tab) is captured',
    { key: '9', code: 'Digit9', ctrlKey: true }, true],
  ['Meta+1 (mac tab switch) is captured',
    { key: '1', code: 'Digit1', metaKey: true }, true],
  ['plain 1 (no browser default) is left alone',
    { key: '1', code: 'Digit1' }, false],
  // Honesty: Chrome handles Ctrl+T/W/Tab in the browser process before the page sees them.
  // Claiming to capture them would be a lie the fullscreen keyboard lock exists to fix.
  ['Ctrl+T is NOT claimed (browser-reserved; only the keyboard lock can win it)',
    { key: 't', code: 'KeyT', ctrlKey: true }, false],
  ['ArrowUp (page scroll) is captured -- migrated from the old inline guard',
    { key: 'ArrowUp', code: 'ArrowUp' }, true],
  ['Space (page scroll) is captured -- migrated from the old inline guard',
    { key: ' ', code: 'Space' }, true],
];
for (const [descr, spec, expected] of PRED) {
  const got = await page.evaluate((s) => window.GXKeys.shouldCapture(s), spec);
  check(got === expected, descr, String(got));
}

// --- real dispatch: prevented, but never swallowed ------------------------------------------
// preventDefault only, never stopPropagation: SDL's own listeners ride the same events, so a
// guard that stops propagation would fix the tab switch by making the key dead in-game too.
const dispatch = (spec) => page.evaluate((s) => {
  document.getElementById(s.focus || 'canvas').focus();
  let sawIt = false;
  const spy = () => { sawIt = true; };
  window.addEventListener('keydown', spy);   // non-capture, like an engine listener
  const e = new KeyboardEvent('keydown',
    Object.assign({ bubbles: true, cancelable: true }, s.init));
  document.getElementById(s.focus || 'canvas').dispatchEvent(e);
  window.removeEventListener('keydown', spy);
  return { prevented: e.defaultPrevented, sawIt };
}, spec);

let r = await dispatch({ init: { key: '1', code: 'Digit1', ctrlKey: true } });
check(r.prevented, 'dispatched Ctrl+1 on the canvas arrives defaultPrevented');
check(r.sawIt, 'and still reaches a later window listener (SDL sees every event)');

r = await dispatch({ init: { key: '1', code: 'Digit1' } });
check(!r.prevented, 'dispatched plain 1 is not prevented');

r = await dispatch({ focus: 'field', init: { key: '1', code: 'Digit1', ctrlKey: true } });
check(!r.prevented, 'Ctrl+1 typed into a text input (MP room key) keeps its browser default');

r = await dispatch({ focus: 'field', init: { key: 'ArrowLeft', code: 'ArrowLeft' } });
check(!r.prevented, 'arrows in a text input keep moving the caret (the old guard broke this)');

r = await dispatch({ init: { key: 'ArrowUp', code: 'ArrowUp' } });
check(r.prevented, 'ArrowUp on the canvas is still prevented (camera scroll, not page scroll)');

// --- the fullscreen affordance --------------------------------------------------------------
const btn = await page.evaluate(() => {
  const el = document.getElementById('gxfs');
  return el ? { inBar: el.parentElement.id, title: el.title } : null;
});
check(!!btn, 'a fullscreen button exists');
check(btn?.inBar === 'mpbar', 'it mounts into the page chrome bar, not over the game', btn?.inBar);
check(/esc/i.test(btn?.title || ''),
  'its tooltip explains the exit gesture (hold Esc), since the lock changes what Esc does');

// Stub the fullscreen and keyboard-lock plumbing: headless Chromium cannot enter real
// fullscreen without a trusted gesture, and the Keyboard Lock spec requires fullscreen. The
// wiring under test is ours; the APIs are the browser's.
await page.evaluate(() => {
  window.__calls = { fs: 0, lock: 0, unlock: 0 };
  document.documentElement.requestFullscreen = () => { window.__calls.fs++; return Promise.resolve(); };
  Object.defineProperty(navigator, 'keyboard', {
    configurable: true,
    value: {
      lock: () => { window.__calls.lock++; return Promise.resolve(); },
      unlock: () => { window.__calls.unlock++; },
    },
  });
  let fsEl = null;
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fsEl });
  window.__setFs = (on) => {
    fsEl = on ? document.documentElement : null;
    document.dispatchEvent(new Event('fullscreenchange'));
  };
});

await page.click('#gxfs');
check(await page.evaluate(() => window.__calls.fs) === 1,
  'clicking the button requests fullscreen');

await page.evaluate(() => window.__setFs(true));
check(await page.evaluate(() => window.__calls.lock) === 1,
  'entering fullscreen locks the keyboard (Ctrl+W/T/1-9 all delivered to the game)');

await page.evaluate(() => window.__setFs(false));
check(await page.evaluate(() => window.__calls.unlock) === 1,
  'leaving fullscreen unlocks it (browser shortcuts come back outside the game)');

// A browser without navigator.keyboard (the API is Chromium-only) must not break fullscreen.
const noKb = await page.evaluate(() => {
  Object.defineProperty(navigator, 'keyboard', { configurable: true, value: undefined });
  try { window.__setFs(true); window.__setFs(false); return true; } catch (e) { return String(e); }
});
check(noKb === true, 'the fullscreenchange handler survives a browser with no Keyboard API', String(noKb));

// --- wiring: the GT-03 trap -----------------------------------------------------------------
// A new web/ script must be (1) tagged in the page, (2) allowlisted by the dev server, and
// (3) copied by the static build. gl-backend.js shipped missing one of the three and the
// failure was a silent 404 -- the page simply never ran it. Textual checks are crude, but
// this exact failure is invisible to every behavioural gate.
const { gameHtml } = await import(join(repo, 'web', 'game-html.mjs'));
for (const byoAssets of [false, true]) {
  const html = gameHtml({ byoAssets });
  check(html.includes('game-keys.js'),
    `the ${byoAssets ? 'BYO' : 'bundled'} page loads game-keys.js`);
}
check(readFileSync(join(repo, 'scripts', 'serve-game.mjs'), 'utf8').includes('/game-keys.js'),
  'serve-game.mjs allowlists /game-keys.js (GT-03: absent means a silent 404 on the dev server)');
check(readFileSync(join(repo, 'scripts', 'build-static.mjs'), 'utf8').includes('game-keys.js'),
  'build-static.mjs copies game-keys.js into dist/ (GT-03: the other build)');

await page.close();
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: game keys — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
