// SPDX-License-Identifier: GPL-3.0-only
// Track A's gate: drive Main Menu -> Options -> change a setting -> Back, entirely
// headlessly, and assert it from evidence rather than from a human looking at a PNG.
//
// The oracle is Options.ini in the IDBFS-backed /gxuser: if the Options screen really
// opened and the setting really changed, the engine writes it on Back/Accept. That is a
// much stronger assertion than pixels, and it reuses the persistence path verified by
// the /gxuser IDBFS work (see docs/OPEN-ITEMS.md §0, "Persistent user data").
//
// Usage:
//   GX_BUILD_DIR=build/wasm-engine-release PORT=8152 node scripts/serve-game.mjs
//   CAPGPU=1 node web-runtime/options-roundtrip-test.mjs http://127.0.0.1:8152/
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { clickAt } from '../scripts/cdp-input.mjs';
import { withSession } from '../scripts/cdp-session.mjs';

const url = process.argv[2] || 'http://127.0.0.1:8152/';
const bootMs = Number(process.argv[3] || 90000);

// Canvas coordinates read from a headless capture of the shell at --window-size=1280,800
// (screenshots come back 1280x713 — see scripts/cap-shot.mjs); /tmp/menu.png and
// /tmp/options-open.png from this session are the reference captures (Task 7 step 1).
// Resolution-dependent — re-derive if the shell layout or window size ever changes.
const OPTIONS_BUTTON = { x: 1029, y: 301 };  // main menu: "OPTIONS" row
const TOGGLE         = { x: 266, y: 372 };   // Options screen: "Alternate Mouse Setup" checkbox
const BACK_BUTTON    = { x: 625, y: 645 };   // Options screen: "ACCEPT" (saves + returns to menu)
// Empty canvas, not on any gadget — used only to absorb the session's first click (see below).
const PRIME_POINT    = { x: 400, y: 500 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await withSession(url, async ({ send, sessionId, logs, screenshot }) => {
    const evalJs = async (expression, awaitPromise = false) => {
      const r = await send('Runtime.evaluate',
        { expression, returnByValue: true, awaitPromise }, sessionId);
      if (r?.exceptionDetails) return { error: r.exceptionDetails.text + ' ' +
        (r.exceptionDetails.exception?.description || '') };
      return { value: r?.result?.value };
    };

    // ---- 1. Wait for the menu -------------------------------------------------------
    // No console "menu ready" marker exists yet (see the same gap noted in
    // options-lod-test.mjs), and a bright-pixel proxy was tried and measured unreliable —
    // the shell's own chrome is dim enough that "menu open" and "Options open" both
    // measure under 1% bright pixels on this build, nowhere near a usable threshold. A
    // fixed boot wait is what every other harness in this repo (cap-shot.mjs,
    // options-lod-test.mjs) already relies on, and it is what was verified to work while
    // deriving the coordinates below, so this test does the same rather than gate on a
    // heuristic that was measured not to discriminate.
    await sleep(bootMs);

    // FS mount check (web/user-data.js installs gxFlushUserData once /gxuser is mounted).
    let mounted = false;
    for (let i = 0; i < 30; i++) {
      const r = await evalJs(
        "(typeof window.gxFlushUserData === 'function' && !!(window.Module && Module.FS))");
      if (r.value === true) { mounted = true; break; }
      await sleep(1000);
    }
    assert.ok(mounted, '/gxuser never mounted (gxFlushUserData or Module.FS absent)');

    const readIni = async () => {
      const r = await evalJs(`(() => { try {
        return new TextDecoder().decode(Module.FS.readFile('/gxuser/Options.ini'));
      } catch (e) { return null; } })()`);
      return r.value ?? '';
    };

    const before = await readIni();
    logs.push('[before] ' + JSON.stringify(before));

    writeFileSync('/tmp/menu.png', await screenshot());
    // Snapshot the menu frame in-page so the "Options really opened" check below can diff
    // against it without shipping raw pixel buffers back over CDP.
    await evalJs(`(() => {
      const c = document.querySelector('canvas');
      const g = document.createElement('canvas'); g.width = 160; g.height = 100;
      g.getContext('2d').drawImage(c, 0, 0, 160, 100);
      window.__gxMenuBaseline = g.getContext('2d').getImageData(0, 0, 160, 100).data;
    })()`);

    // ---- 2. Open Options --------------------------------------------------------------
    // The very first synthetic click of a fresh CDP session is dropped no matter where it
    // lands — verified by probing during this task: a throwaway click on empty canvas
    // (not a gadget) followed by a real click on OPTIONS activates it first try; skipping
    // the throwaway click means the *button's* first click is the one eaten, and it takes
    // a second click on the same button to open it. clickAt()'s hover nudge (Task 6) is
    // still doing its job on every click after that — this is a one-time session-priming
    // quirk, not a per-click defect, and not worth adding an engine-side workaround for.
    await clickAt(send, sessionId, PRIME_POINT.x, PRIME_POINT.y);
    await sleep(800);
    await clickAt(send, sessionId, OPTIONS_BUTTON.x, OPTIONS_BUTTON.y);
    await sleep(2500);

    const optionsPng = await screenshot();
    writeFileSync('/tmp/options-open.png', optionsPng);

    const diffPct = (await evalJs(`(() => {
      const c = document.querySelector('canvas');
      const g = document.createElement('canvas'); g.width = 160; g.height = 100;
      g.getContext('2d').drawImage(c, 0, 0, 160, 100);
      const d = g.getContext('2d').getImageData(0, 0, 160, 100).data;
      const base = window.__gxMenuBaseline;
      let sum = 0;
      for (let i = 0; i < d.length; i++) sum += Math.abs(d[i] - base[i]);
      return +(100 * sum / (d.length * 255)).toFixed(2);
    })()`)).value;
    logs.push('[frameDiffPct] ' + diffPct);
    assert.ok(diffPct > 2,
      `Options click did not visibly change the frame (diff ${diffPct}% <= 2%)`);

    // ---- 3. Change a setting and go Back ----------------------------------------------
    await clickAt(send, sessionId, TOGGLE.x, TOGGLE.y);
    await sleep(1000);
    await clickAt(send, sessionId, BACK_BUTTON.x, BACK_BUTTON.y);
    await sleep(2000);

    // ---- 4. Assert the round trip from Options.ini, not from pixels -------------------
    const after = await readIni();
    logs.push('[after] ' + JSON.stringify(after));
    assert.notEqual(after, before, 'the setting round-tripped to disk');

    // ---- 5. No dropped telemetry records ----------------------------------------------
    const otelLines = logs.filter((l) => l.startsWith('[gxotel] '));
    const dropped = otelLines.filter((l) => l.includes('"n":"tel.dropped"'));
    assert.equal(dropped.length, 0, `telemetry reported dropped records: ${dropped.length}`);

    writeFileSync('/tmp/options-roundtrip.log', logs.join('\n'));
    console.log(`options-roundtrip-test.mjs: PASS (menu -> Options -> toggle -> Back, ` +
      `frameDiff=${diffPct}%, otelLines=${otelLines.length}, dropped=${dropped.length})`);
  }, { gpu: !!process.env.CAPGPU, windowSize: [1280, 800] });
}

main().catch((e) => {
  console.error('options-roundtrip-test.mjs: FAIL —', e.message);
  process.exitCode = 1;
});
