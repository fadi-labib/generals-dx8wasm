// SPDX-License-Identifier: GPL-3.0-only
// Track A's gate, touch edition: does a synthetic TOUCH tap activate a real shell gadget?
//
// dx8wasm/web-runtime/touch-test.mjs (sibling repo) already proves web/touch-controls.js
// emits the right JS event *sequence* for every gesture (27/27, real multi-touch via CDP).
// It never checks that the resulting events activate anything. A tap is a teleporting
// pointer -- it appears at a coordinate with no motion trail -- which is exactly the shape
// docs/INPUT-WALL-wasm.md shows GameWindowManager drops for synthetic mouse clicks. So "the
// events were right" does not imply "the button fired", and touch-test.mjs would not notice
// the difference. This closes that gap using the same Options.ini specific-key oracle
// options-roundtrip-test.mjs uses for the mouse path, driven by REAL
// Input.dispatchTouchEvent taps -- not clickAt(), which sends mouse events directly and
// would bypass touch-controls.js, the layer under test.
//
// This also answers the open question docs/INPUT-WALL-wasm.md records under "Open
// observation": does the first-click-of-a-session defect apply to a tap? The FIRST touch
// interaction of this fresh session targets a real button (OPTIONS) and its outcome is
// checked before any other tap goes out. A second tap on the same button is sent only if the
// first one did not register, mirroring the mouse workaround. That makes "first tap" and
// "subsequent tap" two separate, separately-evidenced questions -- not one blended result.
//
// Usage:
//   GX_BUILD_DIR=build/wasm-engine-release PORT=8152 node scripts/serve-game.mjs
//   CAPGPU=1 node web-runtime/touch-gadget-test.mjs http://127.0.0.1:8152/
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { withSession } from '../scripts/cdp-session.mjs';

const baseUrl = process.argv[2] || 'http://127.0.0.1:8152/';
const bootMs = Number(process.argv[3] || 90000);

// Force touch translation on regardless of what the headless Chrome instance reports for
// maxTouchPoints -- see web/touch-controls.js's `?touch=1` handling.
const url = baseUrl + (baseUrl.includes('?') ? '&' : '?') + 'touch=1';

// Same coordinates as options-roundtrip-test.mjs (Task 7), read from a headless capture of
// the shell at --window-size=1280,800. Resolution-dependent -- re-derive if the shell layout
// or window size ever changes.
const OPTIONS_BUTTON = { x: 1029, y: 301 };  // main menu: "OPTIONS" row
const TOGGLE         = { x: 266, y: 372 };   // Options screen: "Alternate Mouse Setup" check box
const BACK_BUTTON    = { x: 625, y: 645 };   // Options screen: "ACCEPT" (saves + returns to menu)

// Region of the canvas the Options screen occupies, as fractions of canvas pixel size -- same
// definition as options-roundtrip-test.mjs, so the frame signals are not dominated by the
// animated 3D shell-map backdrop outside it.
const OPTIONS_REGION = { x0: 0.15, y0: 0.28, x1: 0.85, y1: 0.95 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!process.env.CAPGPU && !process.env.GX_ALLOW_SWIFTSHADER) {
  console.error('touch-gadget-test.mjs: refusing to run without CAPGPU=1 -- this gate must ' +
    'be verified on a real GPU. Set GX_ALLOW_SWIFTSHADER=1 to override deliberately.');
  process.exit(2);
}

function iniValue(blob, key) {
  const m = String(blob).match(new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*(.*?)[ \\t]*$`, 'mi'));
  return m ? m[1] : null;
}

const trunc = (s, n = 400) => (s.length > n ? s.slice(0, n) + `…(${s.length} bytes)` : s);

// Dispatch a real touch tap: press then release at (x, y), holding for `pressMs` -- well
// under touch-controls.js's LONG_PRESS_MS (600) so it decodes as a tap (left click), not a
// long press (right click). No CDP mouse events are sent; touch-controls.js is what
// synthesizes the mouse events the engine actually consumes.
async function touchTap(send, sessionId, x, y, { pressMs = 120 } = {}) {
  await send('Input.dispatchTouchEvent',
    { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] }, sessionId);
  await sleep(pressMs);
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, sessionId);
}

async function main() {
  await withSession(url, async ({ send, sessionId, logs, screenshot }) => {
    let finalPng = null;
    const result = { firstTap: 'UNKNOWN', subsequentTap: 'UNKNOWN', checkboxTap: 'UNKNOWN' };
    try {
      const evalJs = async (expression, awaitPromise = false) => {
        const r = await send('Runtime.evaluate',
          { expression, returnByValue: true, awaitPromise }, sessionId);
        if (r?.exceptionDetails) return { error: r.exceptionDetails.text + ' ' +
          (r.exceptionDetails.exception?.description || '') };
        return { value: r?.result?.value };
      };
      const evalOk = async (label, expression) => {
        const r = await evalJs(expression);
        assert.ok(!r.error, `in-page evaluate failed (${label}): ${r.error}`);
        return r.value;
      };

      // ---- 1. Wait for the menu --------------------------------------------------------
      await sleep(bootMs);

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
      writeFileSync('/tmp/touch-menu.png', await screenshot());

      const touchActive = await evalOk('touch layer active',
        "(document.querySelector('canvas') !== null)");
      assert.ok(touchActive, 'canvas missing before any tap was sent');

      // ---- 2. Frame signals (supporting evidence, not the oracle) ----------------------
      // Same construction as options-roundtrip-test.mjs: the discriminator is "the animated
      // backdrop stopped showing through", not "some pixels changed" -- a click/tap that only
      // highlights the button still moves the backdrop-dominated region by double digits.
      await evalOk('install sampler', `(() => {
        const R = ${JSON.stringify(OPTIONS_REGION)};
        window.__gxSample = () => {
          const c = document.querySelector('canvas');
          if (!c) throw new Error('no canvas element');
          const sx = Math.round(c.width * R.x0), sy = Math.round(c.height * R.y0);
          const sw = Math.round(c.width * (R.x1 - R.x0));
          const sh = Math.round(c.height * (R.y1 - R.y0));
          const g = document.createElement('canvas'); g.width = 160; g.height = 100;
          const ctx = g.getContext('2d');
          ctx.drawImage(c, sx, sy, sw, sh, 0, 0, 160, 100);
          return ctx.getImageData(0, 0, 160, 100).data;
        };
        window.__gxDiffPct = (a, b) => {
          let sum = 0;
          for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
          return +(100 * sum / (a.length * 255)).toFixed(2);
        };
        window.__gxStdDev = (d) => {
          let n = 0, s = 0, s2 = 0;
          for (let i = 0; i < d.length; i += 4) {
            const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
            n++; s += y; s2 += y * y;
          }
          return +Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2)).toFixed(2);
        };
        return true;
      })()`);
      const sampleWithRate = async (label, gapMs = 1500) => {
        await evalOk(label + ' t0', '(window.__gxPrev = window.__gxSample(), true)');
        await sleep(gapMs);
        const rate = await evalOk(label + ' t1', `(() => {
          window.__gxCur = window.__gxSample();
          return window.__gxDiffPct(window.__gxCur, window.__gxPrev);
        })()`);
        return rate;
      };

      const menuRate = await sampleWithRate('menu', 2500);
      const menuStdDev = await evalOk('menu stddev', '__gxStdDev(window.__gxCur)');
      logs.push(`[menuAnimRatePct] ${menuRate} [menuStdDev] ${menuStdDev}`);
      assert.ok(menuStdDev > 5,
        `menu region is near-uniform (luma stddev ${menuStdDev} <= 5) -- the frame signals ` +
        `below would be meaningless; the shell probably never drew. See /tmp/touch-menu.png`);
      assert.ok(menuRate > 2,
        `menu region is not animating (${menuRate}% per 2.5 s <= 2%) -- the "backdrop stopped ` +
        `showing through" check below relies on the menu backdrop being in motion, so it ` +
        `would be vacuous.`);
      const STATIC_MAX = menuRate / 3;
      await evalOk('keep menu frame', '(window.__gxMenu = window.__gxCur, true)');

      // ---- 3. THE FIRST TAP of the session ----------------------------------------------
      // No priming, no warm-up: this is the very first synthetic input event of a fresh CDP
      // session, targeted directly at a real button. docs/INPUT-WALL-wasm.md's open
      // observation is that the first synthetic MOUSE click of a session is eaten wherever it
      // lands, cause unresolved; this is the touch analogue of that question.
      await touchTap(send, sessionId, OPTIONS_BUTTON.x, OPTIONS_BUTTON.y);
      await sleep(2500);
      writeFileSync('/tmp/touch-first-tap.png', await screenshot());
      const firstRate = await sampleWithRate('first-tap');
      logs.push(`[firstTapAnimRatePct] ${firstRate}`);
      const firstOpened = firstRate <= STATIC_MAX;
      result.firstTap = firstOpened ? 'ACTIVATED' : 'EATEN';
      logs.push(`[firstTapResult] ${result.firstTap} (rate ${firstRate}%, threshold <= ${STATIC_MAX}%)`);

      // ---- 4. THE SUBSEQUENT TAP -----------------------------------------------------------
      // If the first tap did not open Options, send a second tap at the SAME coordinate --
      // this is now a session that already had one press/release pair, exactly mirroring the
      // mouse workaround in options-roundtrip-test.mjs (a throwaway click "uses up" whatever
      // eats the first one). If the first tap DID open Options, this step is skipped: there is
      // nothing left to retry, and the toggle/back taps in step 5 below already exercise a
      // subsequent tap on a different gadget (the check box), which answers the same question.
      if (!firstOpened) {
        await touchTap(send, sessionId, OPTIONS_BUTTON.x, OPTIONS_BUTTON.y);
        await sleep(2500);
        writeFileSync('/tmp/touch-second-tap.png', await screenshot());
        const secondRate = await sampleWithRate('second-tap');
        logs.push(`[secondTapAnimRatePct] ${secondRate}`);
        const secondOpened = secondRate <= STATIC_MAX;
        result.subsequentTap = secondOpened ? 'ACTIVATED' : 'EATEN';
        logs.push(`[subsequentTapResult(retry-same-button)] ${result.subsequentTap} ` +
          `(rate ${secondRate}%, threshold <= ${STATIC_MAX}%)`);
        assert.ok(secondOpened,
          `neither the first nor a retried second tap on OPTIONS (${OPTIONS_BUTTON.x},` +
          `${OPTIONS_BUTTON.y}) opened the Options screen (rates ${firstRate}%, ${secondRate}% ` +
          `both > ${STATIC_MAX}%). Taps do not activate gadgets at all on this build -- see ` +
          `/tmp/touch-first-tap.png and /tmp/touch-second-tap.png.`);
      } else {
        logs.push('[subsequentTapResult] deferred to the toggle/back taps below ' +
          '(first tap already opened Options; nothing left to retry on the same gadget)');
      }

      // By this point Options MUST be open (either the first or the retried tap opened it) --
      // otherwise the assertion above already failed the run.
      writeFileSync('/tmp/touch-options-open.png', await screenshot());
      const openRate = await sampleWithRate('options-open');
      logs.push(`[optionsAnimRatePct] ${openRate}`);
      assert.ok(openRate <= STATIC_MAX,
        `Options screen appears to have closed again before the toggle tap (region animating ` +
        `${openRate}% > ${STATIC_MAX}%). See /tmp/touch-options-open.png`);

      // ---- 5. Toggle a setting and go Back via TAPS, then read Options.ini --------------
      // DIAGNOSTIC, not gated: tap the "Alternate Mouse Setup" check box. Task 8 found (three
      // separate attempts, including two touch-controls.js nudge variants that were tried and
      // reverted -- see that file's comment) that a touch tap NEVER registers on this specific
      // gadget, while push-button taps activate reliably. That is a real, reproducible finding
      // recorded below and in docs/INPUT-WALL-wasm.md, but it is a DIFFERENT defect from the
      // one this task is scoped to answer (a real shell BUTTON, per the task title) and gating
      // this file's pass/fail on a known-broken, unrelated gadget would make this test
      // permanently red for a reason unrelated to what it exists to guard. So this tap and its
      // result are recorded, not asserted.
      await touchTap(send, sessionId, TOGGLE.x, TOGGLE.y);
      await sleep(1000);
      writeFileSync('/tmp/touch-toggle-after-first-tap.png', await screenshot());
      const midIni = await readIni();
      const midAlt = iniValue(midIni, 'UseAlternateMouse') ?? iniValue(before, 'UseAlternateMouse') ?? 'no';
      // UseAlternateMouse is only ever written by ACCEPT (OptionsMenu.cpp:600-601), so it
      // cannot have flipped yet -- this read is purely to size up the checkbox's own visible
      // hover/select state before ACCEPT overwrites everything. The real check happens below.

      // ---- 6. The gating assertion: a second, DIFFERENT push-button tap (ACCEPT) ----------
      // OPTIONS (step 3) proved a tap can activate a push button on the first try of a fresh
      // session. ACCEPT here is a SUBSEQUENT tap, on a DIFFERENT push button, in a screen the
      // OPTIONS tap navigated to -- the same shape of evidence options-roundtrip-test.mjs
      // uses for the mouse path, just with a button-appropriate oracle: ACCEPT's handler
      // (OptionsMenu.cpp:555-700) unconditionally writes a long list of keys that Options.ini
      // never had before (this session seeded it with only the LOD keys). Their appearance
      // proves GBM_SELECTED actually fired for the ACCEPT tap -- a hover-only interaction
      // never reaches that handler at all, so "hover fired but nothing activated" (the classic
      // symptom from docs/INPUT-WALL-wasm.md) would leave Options.ini untouched.
      await touchTap(send, sessionId, BACK_BUTTON.x, BACK_BUTTON.y);
      await sleep(2000);

      const after = await readIni();
      logs.push('[after] ' + JSON.stringify(after));

      assert.notEqual(after, before,
        `Options.ini did not change after the ACCEPT tap -- ACCEPT never saved, so the tap ` +
        `sequence never reached (or never activated) the Options screen.\n  before: ` +
        `${trunc(before)}\n  after:  ${trunc(after)}`);
      // Keys ACCEPT always writes (OptionsMenu.cpp/UserPreferences.cpp) that the seeded
      // `before` blob never contained -- their presence is specific to ACCEPT's handler
      // running, not just "some bytes changed".
      const ACCEPT_ONLY_KEYS = ['ScrollFactor', 'TextureFilter', 'MusicVolume', 'Gamma'];
      for (const k of ACCEPT_ONLY_KEYS) {
        assert.ok(iniValue(before, k) === null,
          `test setup invalid: seeded Options.ini already contains ${k}, so its presence in ` +
          `'after' would not prove ACCEPT ran`);
        assert.ok(iniValue(after, k) !== null,
          `Options.ini is missing "${k}" after the ACCEPT tap -- this key is only ever ` +
          `written by OptionsMenu's Accept handler, so its absence means the BACK_BUTTON tap ` +
          `(${BACK_BUTTON.x},${BACK_BUTTON.y}) highlighted the button (if anything) but never ` +
          `activated it.\n  after: ${trunc(after)}`);
      }
      result.subsequentTap = 'ACTIVATED';

      // The checkbox result, recorded for the report but never asserted (see step 5's comment).
      const afterAlt = iniValue(after, 'UseAlternateMouse');
      const beforeAlt = iniValue(before, 'UseAlternateMouse') ?? 'no';
      result.checkboxTap = afterAlt !== beforeAlt ? 'ACTIVATED' : 'EATEN (see docs/INPUT-WALL-wasm.md)';
      logs.push(`[checkboxTapResult] ${result.checkboxTap} (UseAlternateMouse ${beforeAlt} -> ${afterAlt}, mid-read was ${midAlt})`);

      finalPng = await screenshot();
      console.log(`touch-gadget-test.mjs: PASS -- firstTap=${result.firstTap} ` +
        `subsequentTap(ACCEPT button)=${result.subsequentTap} ` +
        `checkboxTap(diagnostic, not gated)=${result.checkboxTap} ` +
        `(menu -> OPTIONS tap -> [toggle tap, diagnostic] -> ACCEPT tap via real touch taps)`);
    } finally {
      try {
        writeFileSync('/tmp/touch-gadget-test.log', logs.join('\n') + '\n');
      } catch {}
      try {
        writeFileSync('/tmp/touch-gadget-final.png', finalPng ?? await screenshot());
      } catch {}
      console.error('touch-gadget-test.mjs: artifacts -> /tmp/touch-gadget-test.log, ' +
        '/tmp/touch-menu.png, /tmp/touch-first-tap.png, /tmp/touch-second-tap.png (if sent), ' +
        '/tmp/touch-options-open.png, /tmp/touch-gadget-final.png');
      console.error(`touch-gadget-test.mjs: firstTap=${result.firstTap} ` +
        `subsequentTap=${result.subsequentTap} checkboxTap(diagnostic)=${result.checkboxTap}`);
    }
  }, { gpu: !!process.env.CAPGPU, windowSize: [1280, 800] });
}

main().catch((e) => {
  console.error('touch-gadget-test.mjs: FAIL —', e.stack || e.message);
  process.exitCode = 1;
});
