// SPDX-License-Identifier: GPL-3.0-or-later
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
// THE CLICK CHAIN IS NOT "Save/Load -> Save". That was the first draft's mistake, and the engine
// source is what corrected it before a single boot was spent (GeneralsMD PopupSaveLoad.cpp,
// QuitMenu.cpp):
//
//   ESC                       -> ToggleQuitMenu(). Skirmish takes the FULL QuitMenu.wnd, because
//                                the QuitNoSave.wnd branch is gated on isInMultiplayerGame() ||
//                                isInReplayGame(), and isInMultiplayerGame() is GAME_LAN ||
//                                GAME_INTERNET only — GAME_SKIRMISH is neither. It also calls
//                                setGamePaused(TRUE) for skirmish, so the match holds still.
//   ButtonSaveLoad            -> SaveLoadMenuInit: isPopup=TRUE, layout SLLT_SAVE_AND_LOAD, so
//                                updateMenuActions() leaves ButtonSave ENABLED (only SLLT_LOAD_ONLY
//                                disables it). ButtonLoad/ButtonDelete start DISABLED — they are
//                                enabled only once a listbox row with item data is selected.
//   ButtonSave                -> with no row selected this is a NEW save: it unhides SaveDescParent
//                                and calls setEditDescription(), which PREFILLS a default name.
//                                So no typing is required — but nothing has been written yet.
//   ButtonSaveDescConfirm     -> the click that actually calls TheGameState->saveGame(). Omit it
//                                and the harness reports "no file appeared" while the engine is
//                                behaving perfectly.
//
// Saves land in GameState::getSaveDirectory() = getPath_UserData() + "Save/", named ########.sav
// counting up from 00000000.sav. Walking /gxuser recursively finds them wherever UserData points.
//
// One coordinate trap, from the layout itself: ButtonSaveDescConfirm, ButtonOverwriteConfirm and
// ButtonLoadConfirm all sit at the SAME canvas pixel (554,418) because SaveDescParent,
// OverwriteConfirmParent and the load confirm share one rect. A screenshot therefore cannot tell
// you which of the three dialogs you are looking at — another reason the oracle is the filesystem.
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
  await sleep(1500);

  // 4b. ButtonSave only OPENS the description sub-dialog (with a default name already filled in
  //     by setEditDescription). The confirm is what calls TheGameState->saveGame(). Skipping this
  //     click is why an earlier draft of this harness could only ever report "no file appeared".
  const descConfirm = at(saveLoad, 'ButtonSaveDescConfirm');
  console.log(`clicking PopupSaveLoad ButtonSaveDescConfirm at ${descConfirm.x},${descConfirm.y}`);
  await clickAt(send, sessionId, descConfirm.x, descConfirm.y);

  // 5. Poll for a new .sav under /gxuser. The engine writes the save and the IDBFS flush follows,
  //    so give it a real window rather than one sample.
  //
  //    TWO ORACLE BUGS WERE FOUND HERE BY RUNNING IT, and both would have produced a confident
  //    wrong answer:
  //
  //    (a) DIFF BY PATH, NOT BY "path:size". listUser() returns entries as `path:size` so sizes are
  //        visible, but diffing those strings makes any file whose size CHANGED look brand new. A
  //        match is continuously recording /gxuser/Replays/00000000.rep, so that file grows every
  //        few frames and showed up as "new" on the very first poll.
  //    (b) WAIT FOR THE RIGHT FILE, not for any change. The first version broke out of this loop on
  //        the first new entry — which was that growing replay, 2 seconds in, long before a save
  //        could possibly have landed. It then declared no save had been written. The save might
  //        well have worked; the harness simply never waited for it.
  //
  //    Both bugs point the same way: a "something changed" oracle is not an oracle when the system
  //    under test writes to the same tree for other reasons. Name the artifact you expect.
  const pathsOf = (list) => new Set((Array.isArray(list) ? list : [])
    .map((f) => f.slice(0, f.lastIndexOf(':'))));
  const isSav = (f) => /\.sav$/i.test(f.slice(0, f.lastIndexOf(':')));
  const beforePaths = pathsOf(before);

  let after = before, appeared = [], sav = [];
  const saveDeadline = Date.now() + 90000;
  while (Date.now() < saveDeadline) {
    after = await listUser();
    if (Array.isArray(after)) {
      appeared = after.filter((f) => !beforePaths.has(f.slice(0, f.lastIndexOf(':'))));
      sav = appeared.filter(isSav);
      if (sav.length) break;
    }
    await sleep(2000);
  }

  console.log(`/gxuser after : ${Array.isArray(after) ? after.length : '?'} file(s)`);
  if (appeared.length) {
    console.log('NEW PATHS:'); for (const f of appeared) console.log('  ' + f);
  }
  if (sav.length) {
    console.log(`PASS (save half): the save UI wrote ${sav.length} .sav file(s) under /gxuser.`);

    // ---- 6. The LOAD half. -------------------------------------------------------------------
    // TWO oracles now, and they answer different questions:
    //
    //   filesystem  — /gxuser/Save/<map>.map appears  ->  "a load RAN"
    //   logic.frame — the gauge series steps BACKWARDS ->  "the simulation clock was REWOUND"
    //
    // The second one is new: the engine now emits the simulation frame number as a telemetry
    // gauge once per logic update (GameEngine.cpp, GX_TEL_GAUGE("logic.frame", ...)). That closes
    // the gap this file used to record as an open follow-up. It matters because the filesystem
    // oracle alone cannot tell a RESTORE from a fresh map load — the engine writes that .map for
    // both. A rewound frame counter can: m_frame only ever advances during play, so a backwards
    // step means the simulation state was replaced by an earlier one, and the value it resumes at
    // says WHICH earlier one (a fresh game would resume near 0).
    //
    // Read the telemetry from the Node-side `logs` array that withSession already accumulates from
    // CDP console events — the same source step 1 uses. There is no page-side mirror of the
    // telemetry to evaluate against; reaching for one is how you write a probe that reads
    // undefined forever and reports a clean miss.
    //
    // WHY THIS IS NOT A FOURTH TIMING PROXY, given that three of those already lied here: the
    // three failures all read the *arrival time* of records through a batched channel (ring
    // buffer -> 1 Hz flush -> worker boundary -> CDP console event). Batching distorts arrival
    // times; it does not alter record CONTENTS. This oracle reads a value, not a schedule, so the
    // only thing the batching costs is up to ~1 s of lag — handled by polling to a deadline
    // instead of sampling once.
    const spanMs = () => logs.flatMap((l) => {
      const m = /"n":"frame\.logic","ms":([0-9.]+)/.exec(l);
      return m ? [Number(m[1])] : [];
    });
    // matchAll, not exec: one console message can carry a whole flush's worth of NDJSON lines, and
    // exec would take only the first gauge in each — which silently decimates the series and, far
    // worse for this oracle, can drop the exact sample where the backwards step happens.
    const logicFrames = () => logs.flatMap((l) =>
      [...l.matchAll(/"k":"gauge","n":"logic\.frame","v":(-?[0-9.e+]+)/g)].map((m) => Number(m[1])));
    const beforeSpans = spanMs();

    // The simulation frame as of the moment the .sav was detected on disk. This is an UPPER-BOUND
    // approximation of the frame that was actually saved, not the exact value: the FS walk above
    // polls every 2 s, so play continued for up to a poll interval after saveGame() returned. It
    // is used for reporting and for the "not a fresh game" floor below, never for an equality
    // assertion — asserting equality against a value with known slop is how a green gate becomes a
    // flaky one.
    const framesAtSave = logicFrames();
    const frameAtSave = framesAtSave.length ? framesAtSave[framesAtSave.length - 1] : 0;
    if (!framesAtSave.length) {
      console.error('FAIL (harness): no logic.frame gauge records arrived at all. The engine in ' +
        'this bundle predates GX_TEL_GAUGE("logic.frame", ...) in GameEngine.cpp — rebuild ' +
        '(BUILD_TYPE=Release scripts/build-engine.sh z_generals) and re-link the .wasm/.js into ' +
        'the bundle dir, or the load half can only make the weaker "a load ran" claim.');
      return 1;
    }
    console.log(`logic.frame at save time: ~${frameAtSave} (${framesAtSave.length} gauge samples)`);

    console.log('--- load half ---');
    // Shoot the screen before each click. Without this the load half can only report that the
    // pattern did not match, and every explanation stays equally plausible — menu never opened,
    // wrong dialog, disabled button, load failed. One PNG per step tells you which, and costs
    // nothing next to the ~4-minute boot it saves. (Caveat from the layout: the three confirm
    // dialogs share a rect, so shot 4 cannot identify WHICH confirm is up — only that one is.)
    const shot = async (tag) => {
      try {
        const { writeFileSync } = await import('node:fs');
        const p = `/tmp/save-load-${tag}.png`;
        writeFileSync(p, await screenshot());
        console.log(`  shot -> ${p}`);
      } catch { /* best effort */ }
    };
    await shot('1-after-save');

    // DO NOT PRESS ESC AGAIN HERE. ButtonSaveDescConfirm's handler calls closeSaveMenu(), which
    // closes only the save POPUP — the QuitMenu underneath is still open, as shot 1 shows plainly
    // (SAVE/LOAD, OPTIONS, RESTART GAME, EXIT GAME, RETURN TO GAME). ESC runs ToggleQuitMenu(), so
    // pressing it here CLOSES the menu instead of opening it, and every following click lands on
    // the running game world. That is exactly what happened on the first run that got this far: the
    // load silently did nothing while logic frames ticked along at a healthy 40 ms, and the harness
    // could only report that its pattern had not matched.
    //
    // DANGER, and the reason this is not merely a wasted click: with the popup closed, the
    // ButtonLoadConfirm coordinate 554,418 falls inside the QuitMenu's **EXIT GAME** button
    // (roughly x 460-818, y 390-434). Clicking blind into a menu you have not confirmed is up can
    // quit the match. Verify the popup is open before clicking a confirm coordinate.
    console.log('QuitMenu is still open after the save (closeSaveMenu only closes the popup) — ' +
      'going straight to ButtonSaveLoad, no ESC');
    await clickAt(send, sessionId, saveLoadBtn.x, saveLoadBtn.y);
    await sleep(2500);
    await shot('3-saveload-popup');

    // ButtonLoad starts DISABLED: updateMenuActions() enables it only when the selected listbox
    // row carries item data. So a row must be clicked before the button, or the click is a no-op
    // against a disabled gadget.
    //
    // ROW 0 IS NOT A SAVE. The list's first entry is the literal placeholder
    // "***** NEW GAME *****" — the slot you pick to write a NEW save — and it carries no item data,
    // so selecting it leaves LOAD GAME and DELETE greyed out. Clicking the top of the listbox
    // therefore looks like a successful selection and still cannot load anything. Shot 3 shows both
    // rows and both buttons greyed; it is what caught this.
    //
    // Row geometry is measured off that shot at canvas 1280x713: row 0 centres on y≈140 and row 1
    // on y≈157, so the pitch is ~17.4 px and the first row's top edge is ~131. Saves start at
    // index 1. Kept as an explicit index rather than "the first row" so the intent survives someone
    // changing the number.
    const SAVE_ROW = 1;
    const ROW0_CENTRE_Y = 140, ROW_PITCH_Y = 17.4;
    const firstRow = at(saveLoad, 'ListboxGames');
    const rowY = Math.round(ROW0_CENTRE_Y + ROW_PITCH_Y * SAVE_ROW);
    console.log(`clicking ListboxGames row ${SAVE_ROW} (row 0 is the "NEW GAME" placeholder) ` +
      `at ${firstRow.x},${rowY}`);
    await clickAt(send, sessionId, firstRow.x, rowY);
    await sleep(1000);
    await shot('4-row-selected');

    const loadBtn = at(saveLoad, 'ButtonLoad');
    console.log(`clicking PopupSaveLoad ButtonLoad at ${loadBtn.x},${loadBtn.y}`);
    await clickAt(send, sessionId, loadBtn.x, loadBtn.y);
    await sleep(1500);
    await shot('5-load-confirm-dialog');

    const loadConfirm = at(saveLoad, 'ButtonLoadConfirm');
    console.log(`clicking PopupSaveLoad ButtonLoadConfirm at ${loadConfirm.x},${loadConfirm.y}`);
    await clickAt(send, sessionId, loadConfirm.x, loadConfirm.y);

    // Wait for the load-shaped stall, then for normal spans to resume after it.
    //
    // OBSERVABILITY NOTE, learned the hard way on the first run that got this far: report how many
    // fresh spans arrived, not just whether the pattern matched. The first version printed
    // "stall=none, frames after it=0" while a screenshot showed the game running at 60 FPS — which
    // looks like a contradiction until you notice frame.logic is the LOGIC loop and the FPS overlay
    // is the RENDER loop. They stop independently: QuitMenu.cpp calls setGamePaused(TRUE) for
    // skirmish when the ESC menu opens, so logic frames can be at a standstill while rendering
    // continues perfectly. Zero fresh spans is therefore a MEANINGFUL state (paused), not a broken
    // probe, and the numbers below are what let the next reader tell those apart without a reboot.
    // WHAT A LOAD LOOKS LIKE IN THIS TELEMETRY — and what it does NOT look like.
    //
    // The first version of this check hunted for one long frame.logic span, reasoning from the
    // ~1.5 s span the boot map load produces. That is wrong, and it produced a FALSE NEGATIVE on a
    // load that demonstrably worked: 7199 fresh spans arrived, none over 51 ms, so the harness
    // reported failure while the screenshot showed the control bar re-initialised, the dialogs gone
    // and a fresh game up.
    //
    // Restoring a save does not run a long LOGIC FRAME. It runs a blocking load during which no
    // logic frames happen at all. So the signature is a GAP IN SPAN ARRIVAL, not a large span value
    // — the series stops, then restarts. Poll at 500 ms and look for consecutive polls that add
    // nothing: in normal play spans arrive continuously (~30/s here), so a full second of silence
    // does not otherwise occur.
    const GAP_POLLS = 2;          // 2 x 500 ms of no new spans at all
    const RESUME_SPANS = 40;      // and then real frames again afterwards
    let freshCount = 0, maxFresh = 0, gapPolls = 0, sawGap = false, afterGap = 0, gapMs = 0;
    let lastCount = beforeSpans.length, gapStart = 0;
    const loadDeadline = Date.now() + 120000;
    while (Date.now() < loadDeadline) {
      const now = spanMs();
      freshCount = now.length - beforeSpans.length;
      const freshArr = now.slice(beforeSpans.length);
      if (freshArr.length) maxFresh = Math.max(maxFresh, ...freshArr);

      if (now.length === lastCount) {
        if (gapPolls === 0) gapStart = Date.now();
        gapPolls++;
        if (gapPolls >= GAP_POLLS && !sawGap) sawGap = true;
      } else {
        if (sawGap) {
          if (!gapMs) gapMs = Date.now() - gapStart;
          afterGap += now.length - lastCount;
          if (afterGap >= RESUME_SPANS) break;
        }
        gapPolls = 0;
      }
      lastCount = now.length;
      await sleep(500);
    }
    console.log(`load-half telemetry: spans before=${beforeSpans.length}, fresh=${freshCount}, ` +
      `max fresh span=${maxFresh.toFixed(1)} ms, logic gap=${sawGap ? gapMs + ' ms' : 'none'}, ` +
      `spans after gap=${afterGap}`);
    const stall = sawGap ? gapMs : 0, resumed = afterGap;

    // Dump the console tail so the next reader can diagnose without another ~4-minute boot. Engine
    // fprintf(stderr) runs on a Web Worker and never reaches a page-attached CDP harness, so this
    // file is console + telemetry only — absence of an engine error here is NOT evidence there
    // wasn't one.
    try {
      const { writeFileSync } = await import('node:fs');
      writeFileSync('/tmp/save-load-console.log', logs.slice(-4000).join('\n'));
      console.log('  console tail -> /tmp/save-load-console.log');
    } catch { /* best effort */ }

    await shot('6-after-load');

    // THE REAL LOAD ORACLE, and it is the filesystem again — not the timing proxy above.
    //
    // Restoring a save makes the engine write the MAP into the save directory:
    // /gxuser/Save/<map name>.map appears where it did not exist after the save. That is
    // deterministic and causally tied to the restore, unlike the frame-timing proxy, which failed
    // twice before happening to fire once (telemetry reaches this harness in BATCHES from CDP
    // console events, so Node-side arrival time says nothing reliable about when the engine
    // actually stopped). The gap is kept below as corroboration only.
    //
    // This was found by dumping /gxuser after the load instead of inventing a fourth proxy. Every
    // decisive signal in this harness has come from the filesystem; every proxy has misled.
    let loadMap = [], postLoad = [];
    const mapDeadline = Date.now() + 60000;
    while (Date.now() < mapDeadline) {
      postLoad = await listUser();
      loadMap = (Array.isArray(postLoad) ? postLoad : [])
        .filter((f) => /^\/gxuser\/Save\/.*\.map:/i.test(f));
      if (loadMap.length) break;
      await sleep(2000);
    }
    console.log('/gxuser after the load:');
    for (const f of (Array.isArray(postLoad) ? postLoad : [])) console.log('  ' + f);

    // ---- The REWIND oracle: did the simulation clock actually go backwards? -------------------
    // Poll rather than sample once, for the reason in the load-half preamble: the value is
    // trustworthy but its arrival lags by up to one flush interval (~1 s), and the load itself
    // takes several seconds during which no logic frames run at all.
    //
    // `peak` is the high-water mark of the whole series and `resumedAt` the last sample. A restore
    // makes the series step down from `peak` to roughly the saved frame and then climb again from
    // there, so the pair (peak, resumedAt) is what the assertions below read.
    let peak = 0, resumedAt = 0, rewindSeen = false, rewindFrom = 0, rewindTo = 0;
    const RESUME_SAMPLES = 20;   // and then the sim demonstrably ticks on from the restored frame
    let samplesAfterRewind = 0;
    const rewindDeadline = Date.now() + 90000;
    while (Date.now() < rewindDeadline) {
      const series = logicFrames();
      peak = series.length ? Math.max(...series) : 0;
      resumedAt = series.length ? series[series.length - 1] : 0;
      // Walk the series for a backwards step rather than just comparing peak to last: after the
      // restore the sim climbs again, so by the end of a long enough wait `resumedAt` can exceed
      // the pre-load peak and a peak-vs-last comparison would go quietly blind.
      for (let i = 1; i < series.length; i++) {
        if (series[i] < series[i - 1]) {
          rewindSeen = true; rewindFrom = series[i - 1]; rewindTo = series[i];
          samplesAfterRewind = series.length - 1 - i;
          break;
        }
      }
      if (rewindSeen && samplesAfterRewind >= RESUME_SAMPLES) break;
      await sleep(1000);
    }
    console.log(`logic.frame series: peak=${peak}, last=${resumedAt}, rewind=` +
      (rewindSeen ? `${rewindFrom} -> ${rewindTo} (${rewindFrom - rewindTo} frames back), ` +
        `${samplesAfterRewind} samples after it` : 'none'));

    // A rewind to ~0 is a FRESH game, not a restore — and that is a real, distinguishable failure
    // the filesystem oracle cannot see, because the engine writes Save/<map>.map for a plain map
    // load too. The floor is a fraction of the observed save-time frame rather than a hardcoded
    // frame count, so it scales with however long the harness happened to let the match run.
    const FRESH_GAME_FLOOR = Math.max(30, Math.floor(frameAtSave * 0.25));
    const rewoundToSavedState = rewindSeen && rewindTo >= FRESH_GAME_FLOOR;

    if (loadMap.length && rewoundToSavedState) {
      console.log(`PASS (load half, oracle 1 — a load ran): the restore wrote ${loadMap.join(', ')} ` +
        `into the save directory — a file that did not exist after the save.`);
      console.log(`PASS (load half, oracle 2 — the simulation was rewound): logic.frame stepped ` +
        `${rewindFrom} -> ${rewindTo}, ${rewindFrom - rewindTo} frames backwards, then advanced ` +
        `again for ${samplesAfterRewind} samples. m_frame only ever increases during play, so the ` +
        `sim state was replaced by an EARLIER one; and it resumed at ${rewindTo}, not near 0, so ` +
        `it was a saved state (~frame ${frameAtSave} at save time) rather than a fresh game.`);
      console.log(`  corroboration (timing proxy, may legitimately read 'none' — telemetry arrives ` +
        `in batches): logic gap=${sawGap ? gapMs + ' ms' : 'none'}, spans after gap=${afterGap}.`);
      console.log('  SCOPE: together these prove the simulation clock was restored to the saved ' +
        'frame. They still do not diff the restored WORLD (unit positions, resources) against ' +
        'what was saved — no engine signal exposes that. Shot 6 ' +
        '(/tmp/save-load-6-after-load.png) shows the re-initialised control bar.');
      console.log('PASS: save/load UI round-trip drove both halves.');
      return 0;
    }
    // Both oracles are reported before either verdict, because WHICH of them failed is the whole
    // diagnosis: map-but-no-rewind means the engine reloaded the map into a fresh game rather than
    // restoring, which is a genuine engine/UI bug and used to pass this harness silently.
    if (loadMap.length && !rewoundToSavedState) {
      console.error(`FAIL (load half): a load RAN — ${loadMap.join(', ')} appeared — but the ` +
        `simulation clock does not show a restore. ` +
        (rewindSeen
          ? `logic.frame did step back (${rewindFrom} -> ${rewindTo}) but resumed BELOW the ` +
            `fresh-game floor of ${FRESH_GAME_FLOOR} (save-time frame was ~${frameAtSave}), which ` +
            `is what starting a NEW match looks like, not restoring one.`
          : `logic.frame never stepped backwards at all (peak=${peak}, last=${resumedAt}) within ` +
            `90 s. Either the map was reloaded into a fresh game, or the restore did not touch the ` +
            `sim clock.`) +
        ` This is the failure mode the filesystem oracle alone could not see; it is NOT a harness ` +
        `fault the way the three timing proxies in this file's history were — the value here is ` +
        `read from record contents, which batching cannot distort.`);
      try {
        const { writeFileSync } = await import('node:fs');
        writeFileSync('/tmp/save-load-fail.png', await screenshot());
        console.error('  wrote /tmp/save-load-fail.png');
      } catch { /* best effort */ }
      return 1;
    }
    console.error(`FAIL (load half): no <map>.map appeared under /gxuser/Save after ` +
      `ButtonLoadConfirm within 60 s, so no restore ran. The logic.frame gauge agrees or ` +
      `disagrees as follows — read it FIRST, it is the stronger signal: rewind=` +
      (rewindSeen ? `${rewindFrom} -> ${rewindTo}` : 'none') + `, peak=${peak}, last=${resumedAt}. ` +
      `A rewind with no .map would mean the restore worked and the FS oracle is what broke. ` +
      `The frame-timing proxy read logic ` +
      `gap=${stall || 'none'} ms, spans after gap=${resumed}, fresh spans=${freshCount} — treat that ` +
      `as a hint only; it has been wrong in BOTH directions. Check, in order — shot 4: is row ` +
      `${SAVE_ROW} highlighted and are LOAD GAME/DELETE bright rather than grey (row 0 is the ` +
      `"NEW GAME" placeholder and carries no item data)? shot 5: is the "Current game data will be ` +
      `lost" dialog up? shot 6: did the control bar re-initialise anyway? If shot 6 shows a fresh ` +
      `game then the load DID work and this oracle is what is broken — that has already happened ` +
      `three times in this file's history, so check before debugging the engine.`);
    try {
      const { writeFileSync } = await import('node:fs');
      writeFileSync('/tmp/save-load-fail.png', await screenshot());
      console.error('  wrote /tmp/save-load-fail.png');
    } catch { /* best effort */ }
    return 1;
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
    console.error('FAIL (save half): no .sav appeared under /gxuser within 90 s of clicking ' +
      'ButtonSaveDescConfirm. The clicks went to derived, calibrated coordinates and the chain ' +
      'matches PopupSaveLoad.cpp, so the live causes left are: the ESC menu never opened (no ' +
      'QuitMenu means ButtonSaveLoad at 640,241 hit the running match instead), one of the three ' +
      'clicks landed on a disabled or absent gadget, or UserData points somewhere outside /gxuser ' +
      'so getSaveDirectory() writes where this walk cannot see it.');
    if (appeared.length) {
      console.error(`  NOTE: other paths DID appear (${appeared.join(', ')}), so the FS walk works ` +
        `and the engine is writing — just not a save. A growing Replays/*.rep is normal during a ` +
        `match and is not evidence of anything.`);
    }
    console.error('  Next step: read the PNG below — but remember SaveDesc, Overwrite and Load ' +
      'confirms all render at 554,418, so the PNG cannot tell those three apart.');
  }
  try {
    const { writeFileSync } = await import('node:fs');
    writeFileSync('/tmp/save-load-fail.png', await screenshot());
    console.error('  wrote /tmp/save-load-fail.png');
  } catch { /* best effort */ }
  return 1;
}, { gpu });

process.exit(code);
