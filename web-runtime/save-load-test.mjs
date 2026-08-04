// SPDX-License-Identifier: GPL-3.0-only
// Task D1: the save/load UI round-trip, driven headlessly.
//
// What this closes: `user-data-test.mjs` already proves the STORAGE half — write to /gxuser,
// flush, reload, read back. What was never exercised is the UI half: that the in-game menu
// actually creates a save, and that the load dialog actually restores one. Those were filed as
// "needs a human in a live tab" only because synthetic clicks did not work; they do now
// (docs/INPUT-WALL-wasm.md).
//
// COORDINATES ARE DERIVED, NOT GUESSED. Every click target comes from the game's own .wnd
// layout via scripts/wnd-coords.mjs, and the transform is calibrated against the one coordinate
// already known empirically (MainMenu ButtonOptions -> 1029,301). If a layout or canvas size
// changes, calibration fails loudly instead of the harness clicking into empty space. That is
// deliberate: the previous harnesses hardcode pixels read off screenshots, and each such number
// is valid for exactly one window size.
//
// THE ORACLE is the filesystem, not pixels: a save file must appear under /gxuser where none
// was, and after a reload the load dialog must put the engine back into a running game (frame
// spans resume). Pixels would only show that a dialog is on screen, which is not the claim.
//
// Usage (needs a bundle that can start a skirmish, i.e. packed with IN_GAME=1):
//   MAP='Maps\Alpine Assault.map' GX_BUILD_DIR=build/shrunk-audio-only PORT=8195 \
//     node scripts/serve-game.mjs &
//   CAPGPU=1 node web-runtime/save-load-test.mjs http://127.0.0.1:8195/ 480000
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { clickAt, moveTo } from '../scripts/cdp-input.mjs';
import { withSession } from '../scripts/cdp-session.mjs';
import { parseWnd, gadgetCenter, calibrate } from '../scripts/wnd-coords.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
const url = process.argv[2] || 'http://127.0.0.1:8195/';
const bootMs = Number(process.argv[3] || 480000);

// Captures come back 1280x713 for a 1280x800 window (see scripts/cap-shot.mjs).
const CANVAS = { w: 1280, h: 713 };
const WND = join(repo, 'build', 'asset-work', 'wnd');

// Layouts are extracted from WindowZH.big by scripts/bigtool.py; they are retail data and are
// never committed. Fail with the exact command rather than a missing-file stack trace.
for (const f of ['MainMenu.wnd', 'QuitMenu.wnd', 'PopupSaveLoad.wnd']) {
  if (!existsSync(join(WND, f))) {
    console.error(`missing ${join(WND, f)}. Extract the layouts first:\n` +
      `  D="$HOME/Desktop/Command and Conquer Generals Zero Hour/Command and Conquer Generals Zero Hour"\n` +
      `  python3 scripts/bigtool.py extract "$D/WindowZH.big" build/asset-work/wnd-all\n` +
      `  mkdir -p build/asset-work/wnd && cp build/asset-work/wnd-all/Window/Menus/{MainMenu,QuitMenu,PopupSaveLoad}.wnd build/asset-work/wnd/`);
    process.exit(2);
  }
}

const mainMenu = parseWnd(join(WND, 'MainMenu.wnd'));
const quitMenu = parseWnd(join(WND, 'QuitMenu.wnd'));
const saveLoad = parseWnd(join(WND, 'PopupSaveLoad.wnd'));

// Calibrate before clicking anything. ButtonOptions' canvas centre is known to be 1029,301
// from options-roundtrip-test.mjs, which was verified against a real capture.
{
  const c = calibrate(mainMenu, 'ButtonOptions', CANVAS.w, CANVAS.h, { x: 1029, y: 301 });
  if (c.dist > 4) {
    console.error(`coordinate calibration FAILED: ButtonOptions predicted ${c.got.x},${c.got.y} ` +
      `but ${c.expected.x},${c.expected.y} is known good (${c.dist.toFixed(1)} px off). ` +
      `The layout-to-canvas transform in scripts/wnd-coords.mjs no longer matches this build; ` +
      `fix that before trusting any coordinate here.`);
    process.exit(1);
  }
  console.log(`calibration ok (${c.dist.toFixed(1)} px)`);
}

const at = (gadgets, name) => gadgetCenter(gadgets, name, CANVAS.w, CANVAS.h);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const gpu = !!process.env.CAPGPU;
if (!gpu) console.warn('save-load-test: no CAPGPU=1 — SwiftShader runs the shell at a few FPS; ' +
  'the frame-relative clickAt hold adapts, but everything will be slow.');

const code = await withSession(url, async ({ send, sessionId, logs, screenshot }) => {
  const ev = async (expression) => {
    const { result } = await send('Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true }, sessionId);
    return result?.value;
  };
  // Recursive listing of /gxuser. Returns [] when the mount or FS export is missing, which the
  // caller reports rather than crashing on — a missing FS export has silently broken things here
  // before (it broke the BYO importer for weeks).
  const listUser = () => ev(`(() => {
    try {
      const FS = Module.FS; const out = [];
      const walk = (p) => { for (const n of FS.readdir(p)) {
        if (n === '.' || n === '..') continue;
        const f = p === '/' ? '/' + n : p + '/' + n;
        const st = FS.stat(f);
        if (FS.isDir(st.mode)) walk(f); else out.push(f + ':' + st.size);
      }};
      walk('/gxuser'); return out;
    } catch (e) { return ['ERROR:' + e.message]; }
  })()`);
  const frameCount = () => ev(`(window.__gxFrames|0)`);

  // Count frames page-side so "is the game running" is answerable without parsing the log.
  await ev(`(() => { if (window.__gxFrameHook) return; window.__gxFrameHook = 1;
    window.__gxFrames = 0; const t = () => { window.__gxFrames++; requestAnimationFrame(t); };
    requestAnimationFrame(t); })()`);

  // 1. Wait for the game to be in a running match. Frame spans in the console mean the engine
  //    is ticking; a skirmish launched via MAP= goes straight there.
  const deadline = Date.now() + bootMs;
  let inGame = false;
  while (Date.now() < deadline) {
    if (logs.some((l) => /frame\.logic/.test(l))) { inGame = true; break; }
    await sleep(2000);
  }
  if (!inGame) {
    console.error(`FAIL: no frame.logic span within ${bootMs} ms — the match never started, so ` +
      `there is nothing to save. This is a boot problem, not a save/load result.`);
    return 1;
  }
  console.log('match is running (frame.logic spans seen)');
  await sleep(4000);   // let the match settle before touching the UI

  const before = await listUser();
  console.log(`/gxuser before: ${Array.isArray(before) ? before.length : '?'} file(s)`);

  // 2. Wake the shell's input the way every other harness must: ~20 px of pointer MOVEMENT,
  //    because a teleporting synthetic pointer never reveals a hidden menu.
  await moveTo(send, sessionId, 40, 660);
  for (let i = 0; i < 12; i++) {
    await send('Input.dispatchMouseEvent',
      { type: 'mouseMoved', x: 40 + i * 3, y: 660 - i * 3 }, sessionId);
    await sleep(30);
  }

  // 3. ESC opens the in-game menu (QuitMenu.wnd).
  for (const type of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent',
      { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 },
      sessionId);
    await sleep(120);
  }
  await sleep(1500);

  // 4. Save/Load -> Save.
  const saveLoadBtn = at(quitMenu, 'ButtonSaveLoad');
  console.log(`clicking QuitMenu ButtonSaveLoad at ${saveLoadBtn.x},${saveLoadBtn.y}`);
  await clickAt(send, sessionId, saveLoadBtn.x, saveLoadBtn.y);
  await sleep(2000);

  const saveBtn = at(saveLoad, 'ButtonSave');
  console.log(`clicking PopupSaveLoad ButtonSave at ${saveBtn.x},${saveBtn.y}`);
  await clickAt(send, sessionId, saveBtn.x, saveBtn.y);

  // 5. Poll for a new file under /gxuser. The engine writes the save and the IDBFS flush
  //    follows, so give it a real window rather than one sample.
  let after = before, appeared = [];
  const saveDeadline = Date.now() + 60000;
  while (Date.now() < saveDeadline) {
    after = await listUser();
    if (Array.isArray(after) && Array.isArray(before)) {
      const b = new Set(before);
      appeared = after.filter((f) => !b.has(f));
      if (appeared.length) break;
    }
    await sleep(2000);
  }

  console.log(`/gxuser after : ${Array.isArray(after) ? after.length : '?'} file(s)`);
  if (appeared.length) {
    console.log('NEW FILES:'); for (const f of appeared) console.log('  ' + f);
    console.log(`PASS (save half): the save UI created ${appeared.length} file(s) under /gxuser.`);
    console.log('NOTE: the LOAD half is not yet asserted by this harness — see the TODO below.');
    return 0;
  }

  // Distinguish the failure modes rather than reporting one guess.
  const frames = await frameCount();
  if (Array.isArray(after) && after[0]?.startsWith?.('ERROR:')) {
    console.error(`FAIL (harness): /gxuser is not readable — ${after[0]}. Either IDBFS did not ` +
      `mount or Module.FS is not exported; both have broken silently before.`);
  } else if (!frames) {
    console.error('FAIL (harness): no animation frames counted, so the page was not running ' +
      'when clicks were sent.');
  } else {
    console.error('FAIL: no new file under /gxuser after clicking Save. The clicks were sent to ' +
      'derived, calibrated coordinates, so the likely causes are: the ESC menu did not open, ' +
      'Save needs a name typed into the dialog first, or the save landed outside /gxuser.');
    console.error('  Next step: read the PNG below to see which screen is actually up.');
  }
  try {
    const { writeFileSync } = await import('node:fs');
    writeFileSync('/tmp/save-load-fail.png', await screenshot());
    console.error('  wrote /tmp/save-load-fail.png');
  } catch { /* best effort */ }
  return 1;
}, { gpu });

process.exit(code);
