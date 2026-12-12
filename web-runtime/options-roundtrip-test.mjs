// SPDX-License-Identifier: GPL-3.0-or-later
// Track A's gate: drive Main Menu -> Options -> change a setting -> Back, entirely
// headlessly, and assert it from evidence rather than from a human looking at a PNG.
//
// The oracle is Options.ini in the IDBFS-backed /gxuser: if the Options screen really
// opened and the setting really changed, the engine writes it on Back/Accept. That is a
// much stronger assertion than pixels, and it reuses the persistence path verified by
// the /gxuser IDBFS work (see docs/OPEN-ITEMS.md §0, "Persistent user data").
//
// The oracle is deliberately narrow. The Accept handler rewrites a large batch of
// unrelated keys unconditionally on every save (OptionsMenu.cpp:555-700), so "the blob
// changed" proves only that ACCEPT ran. What proves the *checkbox* was activated is
// UseAlternateMouse flipping — a check box is a different gadget type from a push button,
// with a different input path, so it can regress while ACCEPT still works.
//
// Usage:
//   GX_BUILD_DIR=build/wasm-engine-release PORT=8152 node scripts/serve-game.mjs
//   CAPGPU=1 node web-runtime/options-roundtrip-test.mjs http://127.0.0.1:8152/
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { clickAt } from '../scripts/cdp-input.mjs';
import { withSession } from '../scripts/cdp-session.mjs';
import { reduce } from '../../dx8wasm/web-runtime/otel/ndjson-to-otel.mjs';

const url = process.argv[2] || 'http://127.0.0.1:8152/';
const bootMs = Number(process.argv[3] || 90000);

// Canvas coordinates read from a headless capture of the shell at --window-size=1280,800
// (screenshots come back 1280x713 — see scripts/cap-shot.mjs); /tmp/menu.png and
// /tmp/options-open.png from this session are the reference captures (Task 7 step 1).
// Resolution-dependent — re-derive if the shell layout or window size ever changes.
const OPTIONS_BUTTON = { x: 1029, y: 301 };  // main menu: "OPTIONS" row
const TOGGLE         = { x: 266, y: 372 };   // Options screen: "Alternate Mouse Setup" check box
const BACK_BUTTON    = { x: 625, y: 645 };   // Options screen: "ACCEPT" (saves + returns to menu)
// These are fractions of a 1280x713 CANVAS, not page pixels. Since 2026-08-28 the engine renders at
// a clamped/floored resolution (a 713 px window gets the 768 floor) and web/game-html.mjs fit()
// CSS-scales the canvas into the viewport, letterboxed -- so canvas pixels and page pixels differ.
// P() maps a constant through the canvas's live CSS box, which is what the pointer sees. Without it
// this harness clicked the background and reported the check box "did not toggle".
const REF = { w: 1280, h: 713 };
let canvasBox = { left: 0, top: 0, width: REF.w, height: REF.h };
const P = (pt) => ({ x: Math.round(canvasBox.left + pt.x * canvasBox.width / REF.w),
                     y: Math.round(canvasBox.top + pt.y * canvasBox.height / REF.h) });

// The shell boots its main menu HIDDEN and reveals it only after ~20px of pointer MOVEMENT,
// so a teleporting synthetic pointer never wakes it and the session's first click lands on a
// still-hidden button. Cause confirmed 2026-08-01 via the PRIME_VIA A/B in step 3 (motion
// alone, with no button press, is sufficient) — see docs/INPUT-WALL-wasm.md, "RESOLVED
// 2026-08-01". Whether this is masked for real users by incidental pointer travel before their
// first click/tap was NOT tested and should not be assumed either way — see that doc section.
// PRIME_POINT is where the legacy PRIME_VIA=click variant clicks and where the motion sweep
// begins. Because the shell's own window covers the whole canvas there is no point that is
// provably not a gadget, so instead of trusting the coordinate, step 3 below *asserts* this
// click activated nothing. Bottom-left backdrop: away from the menu panel (x > 850) and from
// the #mpbar DOM overlay (top right, web/game-html.mjs), which would swallow the event before
// the canvas ever saw it.
const PRIME_POINT    = { x: 8, y: 704 };

// Region of the canvas the Options screen occupies, as fractions of canvas pixel size, so
// the frame signals below are not dominated by the animated 3D backdrop outside it.
const OPTIONS_REGION = { x0: 0.15, y0: 0.28, x1: 0.85, y1: 0.95 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Real GPU is a plan constraint: SwiftShader hides GPU-only bugs and runs ~5 FPS, which
// also changes the input timing this test depends on. Refuse to silently downgrade.
if (!process.env.CAPGPU && !process.env.GX_ALLOW_SWIFTSHADER) {
  console.error('options-roundtrip-test.mjs: refusing to run without CAPGPU=1 — this gate ' +
    'must be verified on a real GPU. Set GX_ALLOW_SWIFTSHADER=1 to override deliberately.');
  process.exit(2);
}

// Read `key = value` out of an Options.ini blob. Returns null when the key is absent.
function iniValue(blob, key) {
  const m = String(blob).match(new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*(.*?)[ \\t]*$`, 'mi'));
  return m ? m[1] : null;
}

const trunc = (s, n = 400) => (s.length > n ? s.slice(0, n) + `…(${s.length} bytes)` : s);

async function main() {
  await withSession(url, async ({ send, sessionId, logs, screenshot }) => {
    let finalPng = null;
    try {
      const evalJs = async (expression, awaitPromise = false) => {
        const r = await send('Runtime.evaluate',
          { expression, returnByValue: true, awaitPromise }, sessionId);
        if (r?.exceptionDetails) return { error: r.exceptionDetails.text + ' ' +
          (r.exceptionDetails.exception?.description || '') };
        return { value: r?.result?.value };
      };
      // Same as evalJs, but an in-page exception is a test failure rather than a silent
      // undefined that turns into a nonsense assertion message.
      const evalOk = async (label, expression) => {
        const r = await evalJs(expression);
        assert.ok(!r.error, `in-page evaluate failed (${label}): ${r.error}`);
        return r.value;
      };

      // ---- 1. Wait for the menu ------------------------------------------------------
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

      // ---- 2. Frame signals (supporting evidence, not the oracle) ----------------------
      // Two measurements, both bounded to the Options region:
      //   * how much the region changes between two frames (its animation rate), and
      //   * how much it changed across a click.
      // The animation rate is what discriminates: the main menu's region is the animated
      // shell-map backdrop (measured 10.2-10.7% per 2.5 s on this build), while the Options
      // screen is an opaque static panel (measured 0.44%). A plain "the frame changed"
      // threshold does *not* discriminate — a click that only highlighted the button and
      // never opened Options still measured 15.5-15.7% here, because the backdrop alone
      // moves that much. So the check is "the backdrop stopped showing through", not
      // "some pixels changed".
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
        // Luminance spread: a blank/black region has ~0, so this catches "the baseline was
        // trivial, therefore anything drawn later clears the threshold".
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
      // Sample twice, `gapMs` apart, and return the change between them. The menu baseline
      // uses a longer gap than the later probes; that is safe because the backdrop's diff
      // saturates well before 1.5 s (measured 12.6% over 1.5 s vs 10.9% over 2.5 s), so a
      // shorter gap does not make a still-animating region look static.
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
        `menu region is near-uniform (luma stddev ${menuStdDev} <= 5) — the frame signals ` +
        `below would be meaningless; the shell probably never drew. See /tmp/menu.png`);
      assert.ok(menuRate > 2,
        `menu region is not animating (${menuRate}% per 2.5 s <= 2%) — the "backdrop stopped ` +
        `showing through" check below relies on the menu backdrop being in motion, so it ` +
        `would be vacuous. Either rendering stalled or the shell map is not playing.`);
      const STATIC_MAX = menuRate / 3;   // "no longer the animated backdrop"

      // ---- 3. Absorb the session's first click ----------------------------------------
      // CONFIRMED 2026-08-01: the session's first click was never "eaten" by click handling.
      // The shell boots its main menu HIDDEN and plays the reveal transition only after ~20px
      // of pointer MOVEMENT (web/touch-controls.js documents the same gate in its "first-tap
      // trap" comment, and works around it by nudging the cursor until the player touches
      // something). A synthetic pointer teleports, supplies no motion, and so never wakes the
      // menu — the first click landed on a still-hidden button.
      //
      // This is the fourth hypothesis from docs/INPUT-WALL-wasm.md, and the first to survive a
      // real test: three real boots on the real GPU (CAPGPU=1), one per arm —
      //   PRIME_VIA=none   -> FAIL at the OPTIONS-open assertion (defect reproduces, no priming)
      //   PRIME_VIA=motion -> PASS (~200px of travel in 20px steps, no button press at all)
      //   PRIME_VIA=click  -> PASS (the old workaround, kept so the A/B stays re-runnable)
      // Movement alone is sufficient to wake the menu; a press is not part of what's needed.
      // `motion` is now the default so the harness spends motion, not a whole throwaway click.
      //
      // Consequence beyond this rig: a real pointer's first tap or click on a freshly-loaded
      // page is, mechanically, spent waking the UI rather than acting on it — the same gate a
      // human hits, not merely this harness's synthetic one. Whether that is masked in practice
      // depends on how much incidental pointer travel precedes the first real click/tap in
      // typical use (real mouse hardware supplies a continuous motion trail while travelling to
      // a target, and web/touch-controls.js already runs its own periodic wake-mousemove for
      // touch sessions) — that incidental-coverage question was not tested here and should not
      // be assumed either way before someone checks it against a human session.
      //   PRIME_VIA=none  -> control; expected to FAIL. If it ever PASSES the reveal gate is
      //                      gone and this step can be deleted outright.
      canvasBox = JSON.parse(await evalOk('canvas box',
        `(() => { const r = document.querySelector('canvas').getBoundingClientRect(); return JSON.stringify({ left: r.left, top: r.top, width: r.width, height: r.height }); })()`));
      logs.push('[canvasBox] ' + JSON.stringify(canvasBox));
      const primeVia = process.env.PRIME_VIA || 'motion';
      if (primeVia === 'click') {
        await clickAt(send, sessionId, P(PRIME_POINT).x, P(PRIME_POINT).y);
      } else if (primeVia === 'motion') {
        // ~200px of travel in 20px steps, no button, ending well away from the menu panel so
        // nothing here can be confused with hovering the target button.
        for (let i = 0; i < 10; i++) {
          await send('Input.dispatchMouseEvent',
            { type: 'mouseMoved', x: P(PRIME_POINT).x + i * 20, y: P(PRIME_POINT).y }, sessionId);
          await sleep(40);
        }
      }
      await sleep(1200);
      const primeRate = await sampleWithRate('prime');
      logs.push(`[primeAnimRatePct] ${primeRate}`);
      assert.ok(primeRate > STATIC_MAX,
        `the throwaway priming click at (${PRIME_POINT.x},${PRIME_POINT.y}) appears to have ` +
        `activated something: the region stopped animating (${primeRate}% <= ${STATIC_MAX}%), ` +
        `which is what opening a static screen looks like. That coordinate is supposed to hit ` +
        `no gadget — re-derive it. See /tmp/options-final.png`);

      // ---- 4. Open Options ------------------------------------------------------------
      // Keep the last menu frame so the magnitude of the change is on record too.
      await evalOk('keep menu frame', '(window.__gxMenu = window.__gxCur, true)');
      await clickAt(send, sessionId, P(OPTIONS_BUTTON).x, P(OPTIONS_BUTTON).y);
      await sleep(2500);
      writeFileSync('/tmp/options-open.png', await screenshot());

      const openRate = await sampleWithRate('options');
      const openDiff = await evalOk('options diff vs menu',
        'window.__gxDiffPct(window.__gxCur, window.__gxMenu)');
      logs.push(`[optionsAnimRatePct] ${openRate} [optionsDiffVsMenuPct] ${openDiff}`);
      // Supporting signal only — the proof that Options opened is the Options.ini write below.
      assert.ok(openRate <= STATIC_MAX,
        `the OPTIONS click did not replace the animated backdrop with a static screen: the ` +
        `region is still changing ${openRate}% per 1.5 s (menu backdrop measured ` +
        `${menuRate}% per 2.5 s; expected <= ${STATIC_MAX}% once an opaque Options panel ` +
        `covers it). A click that only highlights the button looks exactly like this. ` +
        `See /tmp/menu.png and /tmp/options-open.png`);

      // ---- 5. Change a setting and go Back --------------------------------------------
      // TOGGLE_VIA selects HOW the check box is actuated, so this gate doubles as the A/B rig
      // for the "a check box never registers a touch tap" defect (docs/INPUT-WALL-wasm.md).
      // Default `native` is the gated path. The other two reproduce, in isolation, the exact
      // event shapes web/touch-controls.js can emit — so a claim about which shape the engine
      // accepts is settled by re-running this gate with one variable changed, not by a
      // throwaway script. Timing is NOT the variable under test here: Task 8 already refuted
      // that (a two-motion nudge, same-tick and with real 40/60ms gaps, left the check box
      // HILITED but unactivated), which is why these variants differ by event TYPE.
      const toggleVia = process.env.TOGGLE_VIA || 'native';
      if (toggleVia === 'native') {
        await clickAt(send, sessionId, P(TOGGLE).x, P(TOGGLE).y);
      } else {
        // Both variants are dispatched from inside the page, exactly as touch-controls.js does
        // it, so they carry isTrusted:false and bypass CDP's own pointer-event synthesis.
        const ctor = toggleVia === 'pointerevent' ? 'PointerEvent' : 'MouseEvent';
        const extra = toggleVia === 'pointerevent'
          ? `, pointerId: 1, pointerType: 'mouse', isPrimary: true` : '';
        const holdMs = Number(process.env.TOGGLE_HOLD_MS || 60);
        await send('Runtime.evaluate', { awaitPromise: true, expression: `(async () => {
          const c = document.querySelector('canvas');
          const at = (type, buttons) => c.dispatchEvent(new ${ctor}(type, {
            bubbles: true, cancelable: true, view: window, detail: 1,
            clientX: ${P(TOGGLE).x}, clientY: ${P(TOGGLE).y},
            screenX: ${P(TOGGLE).x}, screenY: ${P(TOGGLE).y},
            button: 0, buttons${extra} }));
          at('${ctor === 'PointerEvent' ? 'pointermove' : 'mousemove'}', 0);
          await new Promise(r => setTimeout(r, 40));
          at('${ctor === 'PointerEvent' ? 'pointerdown' : 'mousedown'}', 1);
          await new Promise(r => setTimeout(r, ${holdMs}));
          at('${ctor === 'PointerEvent' ? 'pointerup' : 'mouseup'}', 0);
          return true;
        })()` }, sessionId);
      }
      await sleep(1000);
      await clickAt(send, sessionId, P(BACK_BUTTON).x, P(BACK_BUTTON).y);
      await sleep(2000);

      // ---- 6. Assert the round trip from Options.ini, not from pixels ------------------
      const after = await readIni();
      logs.push('[after] ' + JSON.stringify(after));

      // Weak check: ACCEPT ran at all. A total regression (input wall back up -> no Options
      // screen -> no ACCEPT -> no write) shows up here.
      assert.notEqual(after, before,
        `Options.ini did not change — ACCEPT never saved, so the click sequence never ` +
        `reached the Options screen.\n  before: ${trunc(before)}\n  after:  ${trunc(after)}`);

      // Strong check: the *check box* was activated. Absent in `before` means the engine
      // default, m_useAlternateMouse = FALSE (GlobalData.cpp:1083) -> "no".
      const beforeAlt = iniValue(before, 'UseAlternateMouse') ?? 'no';
      const afterAlt = iniValue(after, 'UseAlternateMouse');
      logs.push(`[UseAlternateMouse] ${beforeAlt} -> ${afterAlt}`);
      assert.ok(afterAlt === 'yes' || afterAlt === 'no',
        `UseAlternateMouse missing or unparseable in the saved Options.ini ` +
        `(got ${JSON.stringify(afterAlt)}); ACCEPT writes it on every save, so this means ` +
        `the save did not come from the Options screen.\n  after: ${trunc(after)}`);
      // UN-QUARANTINED 2026-08-08. This assertion was quarantined on 2026-08-07 as a regression
      // (passed 2026-07-31, failed during that day's CI_HEAVY attempts, coordinate drift ruled
      // out via the .wnd-derived centre). On 2026-08-08 it passed 4/4 consecutive runs with the
      // hard gate on, per the quarantine block's own restore condition, so the assertion is
      // unconditional again.
      //
      // The 08-07 failure's root cause was NEVER established — the defect stopped reproducing
      // before it could be bisected. What is on record: the failures happened mid-CI_HEAVY under
      // GPU contention with an unrecorded Chrome version, and the same day boundary saw a second
      // unexplained behaviour shift (uncapped fps 88 -> ~200, RESULTS-2026-08-08). Both point at
      // the browser changing underneath the project (Chrome 151.0.7922.75 on 08-08); neither is
      // proven. If THIS assertion fails again, capture `google-chrome --version` in the failure
      // record first — that is the variable 08-07 lost.
      assert.notEqual(afterAlt, beforeAlt,
        `the "Alternate Mouse Setup" check box did not toggle: UseAlternateMouse stayed ` +
        `"${beforeAlt}" across ACCEPT. Other keys may well have changed — the Accept handler ` +
        `rewrites them unconditionally — so this is a check-box-specific failure: either ` +
        `TOGGLE (${TOGGLE.x},${TOGGLE.y}) drifted off the gadget, or check-box gadgets ` +
        `stopped receiving synthetic clicks while push buttons still work. This regressed ` +
        `once before (quarantined 2026-08-07, cause never found, un-quarantined 2026-08-08): ` +
        `record google-chrome --version alongside this failure before investigating.`);

      // ---- 7. Telemetry ---------------------------------------------------------------
      // dx8wasm_tel_pump() (dx8wasm/runtime/telemetry/telemetry.cpp) now publishes
      // "tel.dropped" as a delta-per-flush counter, suppressed when the delta is zero, so
      // a "no dropped records" assertion is no longer structurally unfailable. Presence is
      // the failure signal (records were lost), not absence, so assert on presence rather
      // than on a specific count.
      const otelLines = logs.filter((l) => l.startsWith('[gxotel] '));
      const otel = reduce(otelLines.map((l) => l.slice('[gxotel] '.length)));
      assert.ok(!otel.counters['tel.dropped'],
        `telemetry ring dropped ${otel.counters['tel.dropped']} record(s) during this run ` +
        `(tel.dropped present) — this run's counts are missing an unknown amount and must ` +
        `not be trusted; rerun rather than treating them as a floor.`);

      finalPng = await screenshot();
      console.log(`options-roundtrip-test.mjs: PASS (menu -> Options -> toggle -> ACCEPT, ` +
        `UseAlternateMouse ${beforeAlt}->${afterAlt}, animRate ${menuRate}%->${openRate}%, ` +
        `otelLines=${otelLines.length})`);
    } finally {
      // Artifacts must survive a failure — on a red run these are the only evidence.
      try {
        writeFileSync('/tmp/options-roundtrip.log', logs.join('\n') + '\n');
      } catch {}
      try {
        writeFileSync('/tmp/options-final.png', finalPng ?? await screenshot());
      } catch {}
      console.error('options-roundtrip-test.mjs: artifacts -> /tmp/options-roundtrip.log, ' +
        '/tmp/menu.png, /tmp/options-open.png, /tmp/options-final.png');
    }
  }, { gpu: !!process.env.CAPGPU, windowSize: [1280, 800] });
}

main().catch((e) => {
  console.error('options-roundtrip-test.mjs: FAIL —', e.stack || e.message);
  process.exitCode = 1;
});
