// SPDX-License-Identifier: GPL-3.0-or-later
// D2: the REPLAY MENU, driven end to end — menu -> ButtonReplay -> select row 0 ->
// ButtonLoadReplay -> live playback, with an oracle that cannot pass vacuously.
//
// Everything expensive here was specified on paper first (SESSION-RECORD-2026-08.md §4, read out
// of ReplayMenu.cpp before any boot was spent). The load-bearing decisions, all from that spec:
//
// THE ORACLE IS `replay.crc_compared` (Recorder.cpp:1126), and it is the right shape twice over:
//   - POSITIVE proof playback ran. frame.logic is not — ReplaySimulation.cpp calls playbackFile()
//     then execute() WITHOUT checking the return value, so a rejected replay still ticks
//     thousands of logic frames: a full green run with nothing replayed (HARNESS-TRAPS §1).
//   - It CANNOT be polluted by anything before the click. The only call site
//     (GameLogicDispatch.cpp:2426) is gated on TheRecorder->isPlaybackMode(), so the counter sits
//     at exactly 0 until menu-driven playback starts. This file asserts that zero BEFORE clicking
//     (the causality half), then the rise AFTER (the playback half).
//
// BOOT STRAIGHT TO THE SHELL and INJECT the replay. Do not exit a match to reach the menu — ESC ->
// ButtonExit raises QuitMessageBoxYesNo whose YES is runtime-positioned and not .wnd-derivable
// (HARNESS-TRAPS §2). The injector is the one debugged for replay-determinism-test.mjs, including
// its hard-won detail: do NOT touch Module.preRun until the real Module exists (identified by its
// `arguments` array) — web/game-html.mjs overwrites window.Module wholesale and silently orphans
// an early hook.
//
// THE REPLAY COMES FROM replay-determinism-test.mjs's CACHE, fingerprint-checked against the
// current wasm. Recording our own would cost a second ~150 s boot for bytes the determinism gate
// already produced; in ci.sh this file runs AFTER that gate, so the cache is fresh by
// construction. A missing/mismatched cache is a loud exit-2 preflight, not a silent re-record.
//
// FOUR WAYS THE CLICK CHAIN ENDS SOMEWHERE OTHER THAN PLAYBACK (ReplayMenu.cpp:585-620), all of
// which leave the oracle at 0 and fail this test with the table below in the message:
//   no listbox selection      -> modal MessageBoxOk (swallows every later click)
//   unreadable file           -> "REPLAY NOT FOUND"
//   map not in the map cache  -> "MAP NOT FOUND" (most likely first failure on wasm)
//   version mismatch          -> MessageBoxOkCancel (OK loads anyway — needs a SECOND click this
//                                file does not perform; same-build fingerprint prevents this)
// Row 0 is a REAL replay, not a "NEW GAME" placeholder (PopulateReplayFileListbox resets and adds
// one entry per file) — D1's SAVE_ROW=1 must not be copied. ButtonLoadReplay is NEVER disabled,
// so clicking it with nothing selected is the modal above, not a no-op.
//
// Usage:
//   CAPGPU=1 node web-runtime/replay-menu-test.mjs
//   (needs /tmp/replay-determinism-cache.json from `replay-determinism-test.mjs record`,
//    or CACHE_FILE pointing at one, recorded against the same GeneralsXZH.wasm)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { withSession } from '../scripts/cdp-session.mjs';
import { clickAt } from '../scripts/cdp-input.mjs';

const ENG = join(dirname(fileURLToPath(import.meta.url)), '..');

// Same sibling-checkout preflight as replay-determinism-test.mjs (HP-05/HP-09): the reducer is
// deliberately not vendored — it is coupled to the telemetry format dx8wasm emits.
const REDUCER = join(ENG, '..', 'dx8wasm', 'web-runtime', 'otel', 'ndjson-to-otel.mjs');
if (!existsSync(REDUCER)) {
  console.error(
    `replay-menu-test.mjs: missing sibling checkout: ${REDUCER}\n` +
    `  This repo expects dx8wasm checked out BESIDE it. Fix:\n` +
    `    git -C "${join(ENG, '..')}" clone git@github.com:fadi-labib/dx8wasm.git`);
  process.exit(2);
}
const { reduce } = await import(REDUCER);

if (!process.env.CAPGPU && !process.env.GX_ALLOW_SWIFTSHADER) {
  console.error('replay-menu-test.mjs: refusing to run without CAPGPU=1 -- this gate must be ' +
    'verified on a real GPU. Set GX_ALLOW_SWIFTSHADER=1 to override deliberately.');
  process.exit(2);
}

const BUILD_DIR = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
const PORT = Number(process.env.PORT || 8193);
const BOOT_MS = Number(process.env.BOOT_MS || 100000);
const PLAY_WAIT_MS = Number(process.env.PLAY_WAIT_MS || 120000);
const CACHE_FILE = process.env.CACHE_FILE || '/tmp/replay-determinism-cache.json';
const REPLAY_PATH = '/gxuser/Replays/00000000.rep';
const OUT = process.env.OUT || '/tmp/replay-menu';

// .wnd-derived, canvas 1280x713 (scripts/wnd-coords.mjs against MainMenu.wnd/ReplayMenu.wnd).
//
// THE MAIN MENU IS A FLYOUT SYSTEM and the coordinate table in SESSION-RECORD-2026-08.md §3
// omitted the step that matters: MainMenu.wnd holds SIX overlapping button columns at the same
// x=1030 — the top level (ButtonSinglePlayer 159 / ButtonMultiplayer 207 / ButtonLoadReplay 254
// / ButtonOptions 302…) and one flyout per category, all sharing those y positions. Clicking
// (1030,206) on the top level hits ButtonMultiplayer and opens the ONLINE/NETWORK flyout — the
// first run of this file did exactly that (screenshot-diagnosed), the same square mp-2p died on.
// The correct chain is: top-level ButtonLoadReplay (254) -> flyout opens -> ButtonReplay (206).
// A y-coordinate here means nothing without saying WHICH menu state is open (§3's own "a
// dialog's identity comes from what preceded it" rule, applying to the menu itself).
const BTN_CATEGORY = { x: 1030, y: 254 };   // MainMenu top level: ButtonLoadReplay (the flyout opener)
const BTN_REPLAY = { x: 1030, y: 206 };     // Load/Replay flyout: ButtonReplay
const ROW0 = { x: 496, y: 190 };            // ListboxReplayFiles spans y~181-509; row 0 centre ~190
const BTN_LOAD_REPLAY = { x: 1038, y: 203 };
const PRIME_POINT = { x: 8, y: 704 };       // options-roundtrip's motion-prime, same reveal gate

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Preflight: the cached replay, fingerprint-checked (same scheme as the determinism gate:
// a .rep played against a different build fails as a header rejection that still ticks logic
// frames — the exact vacuous pass this file exists to rule out).
let cache;
try { cache = JSON.parse(readFileSync(CACHE_FILE, 'utf8')); }
catch (e) {
  console.error(`replay-menu-test.mjs: could not read ${CACHE_FILE}: ${e.message}\n` +
    `  Run the determinism gate's record phase first:\n` +
    `    CAPGPU=1 node web-runtime/replay-determinism-test.mjs record`);
  process.exit(2);
}
const wasmPath = join(ENG, BUILD_DIR, 'GeneralsMD', 'GeneralsXZH.wasm');
const wasmSha = createHash('sha256').update(readFileSync(wasmPath)).digest('hex');
if (cache.buildFingerprint?.sha256 !== wasmSha) {
  console.error(`replay-menu-test.mjs: ${CACHE_FILE} was recorded against a DIFFERENT build\n` +
    `  cache: ${cache.buildFingerprint?.sha256?.slice(0, 16)}…  current: ${wasmSha.slice(0, 16)}…\n` +
    `  Re-record: CAPGPU=1 node web-runtime/replay-determinism-test.mjs record`);
  process.exit(2);
}
const replayB64 = cache.replayB64;
assert.ok(replayB64 && Buffer.from(replayB64, 'base64').length > 64,
  `cache carries no usable replay bytes (${CACHE_FILE})`);

// Shell boot: NO MAP, NO EXTRA — the menu is the point.
const env = { ...process.env, PORT: String(PORT), GX_BUILD_DIR: BUILD_DIR };
delete env.MAP; delete env.EXTRA;
const srv = spawn('node', ['scripts/serve-game.mjs'], { cwd: ENG, env, stdio: 'ignore' });
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch {} });
await sleep(1500);

// The injector, adapted from replay-determinism-test.mjs (see its long comment for the two traps
// it encodes: the Module-overwrite orphaning and the gxUserDataState/IDBFS race).
const injectSource = `(() => {
  var B64 = ${JSON.stringify(replayB64)};
  var tries = 0;
  (function waitForModule() {
    if (window.Module && Array.isArray(window.Module.arguments)) {
      var Module = window.Module;
      Module.preRun = Module.preRun || [];
      Module.preRun.push(function () {
        Module.addRunDependency('gx-replay-inject');
        (function poll() {
          if (window.gxUserDataState === 'pending') { setTimeout(poll, 50); return; }
          try {
            var FS = Module.FS;
            try { FS.mkdirTree('/gxuser/Replays'); } catch (e) {}
            var bin = atob(B64);
            var bytes = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            FS.writeFile('${REPLAY_PATH}', bytes);
            console.log('[gxreplay] injected ' + bytes.length + ' bytes into ${REPLAY_PATH} ' +
              '(gxUserDataState=' + window.gxUserDataState + ')');
          } catch (e) {
            console.log('[gxreplay] injection FAILED: ' + e.message);
          }
          Module.removeRunDependency('gx-replay-inject');
        })();
      });
      console.log('[gxreplay] preRun hook installed after ' + tries + ' polls');
      return;
    }
    if (++tries > 4000) { console.log('[gxreplay] gave up waiting for window.Module'); return; }
    setTimeout(waitForModule, 10);
  })();
})();`;

const gxotel = (logs) => logs.filter((l) => l.startsWith('[gxotel] ')).map((l) => l.slice(9));
const crcCount = (logs) => reduce(gxotel(logs)).counters['replay.crc_compared'] ?? 0;

let verdict = null;
await withSession('about:blank', async ({ send, sessionId, logs, screenshot }) => {
  await send('Page.addScriptToEvaluateOnNewDocument', { source: injectSource }, sessionId);
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` }, sessionId);
  console.error(`replay-menu-test.mjs: booting shell (waiting ${BOOT_MS} ms)…`);
  await sleep(BOOT_MS);
  writeFileSync(`${OUT}-menu.png`, await screenshot());

  // The injection has its own oracle: the byte-count line from inside the page. Without this, a
  // failed write plays back against nothing and the empty-listbox modal gets misdiagnosed.
  const injected = logs.find((l) => l.startsWith('[gxreplay] injected '));
  assert.ok(injected,
    `the replay bytes never landed in ${REPLAY_PATH} — no '[gxreplay] injected' line. ` +
    `Lines seen: ${logs.filter((l) => l.startsWith('[gxreplay]')).join(' | ') || '(none)'}`);

  // Motion prime — same reveal gate options-roundtrip drives (its PRIME_VIA experiments).
  for (let i = 0; i < 10; i++) {
    await send('Input.dispatchMouseEvent',
      { type: 'mouseMoved', x: PRIME_POINT.x + i * 20, y: PRIME_POINT.y }, sessionId);
    await sleep(40);
  }
  await sleep(1200);

  await clickAt(send, sessionId, BTN_CATEGORY.x, BTN_CATEGORY.y);  // open the Load/Replay flyout
  await sleep(1500);
  await clickAt(send, sessionId, BTN_REPLAY.x, BTN_REPLAY.y);      // then REPLAY inside it
  await sleep(2500);
  writeFileSync(`${OUT}-replaymenu.png`, await screenshot());

  // CAUSALITY HALF of the oracle: before ButtonLoadReplay, the counter must be exactly 0 —
  // isPlaybackMode() gates the only call site, and nothing in this boot has recorded or played.
  const before = crcCount(logs);
  assert.equal(before, 0,
    `replay.crc_compared is ${before} before ButtonLoadReplay was ever clicked — the oracle is ` +
    `polluted and cannot attribute playback to the click; investigate before trusting anything`);

  await clickAt(send, sessionId, ROW0.x, ROW0.y);          // select row 0 (a REAL replay, no
  await sleep(1000);                                        // NEW-GAME placeholder here)
  writeFileSync(`${OUT}-selected.png`, await screenshot());
  await clickAt(send, sessionId, BTN_LOAD_REPLAY.x, BTN_LOAD_REPLAY.y);

  // PLAYBACK HALF: poll the counter to a deadline. Values are trustworthy over the batching
  // channel; schedules are not (HARNESS-TRAPS §1) — so poll for the value, don't time arrival.
  console.error(`replay-menu-test.mjs: clicked LOAD REPLAY; polling replay.crc_compared ` +
    `(up to ${PLAY_WAIT_MS} ms)…`);
  const deadline = Date.now() + PLAY_WAIT_MS;
  let after = 0;
  while (Date.now() < deadline) {
    after = crcCount(logs);
    if (after > 0) break;
    await sleep(2000);
  }
  writeFileSync(`${OUT}-final.png`, await screenshot());
  assert.ok(after > 0,
    `replay.crc_compared never rose after clicking ButtonLoadReplay — playback did not start. ` +
    `The four dead ends (ReplayMenu.cpp:585-620): no row selected -> modal MessageBoxOk; ` +
    `unreadable file -> "REPLAY NOT FOUND"; map missing from the map cache -> "MAP NOT FOUND" ` +
    `(historically the likely one on wasm — see ARCHIVE-PRECEDENCE-wasm.md); version mismatch ` +
    `-> OkCancel needing a second click (ruled out here by the build fingerprint). ` +
    `See ${OUT}-selected.png and ${OUT}-final.png for which dialog is on screen.`);

  const rec = reduce(gxotel(logs));
  verdict = { after, records: gxotel(logs).length, malformed: rec.malformed };
}, { gpu: !!process.env.CAPGPU });

try { srv.kill('SIGKILL'); } catch {}

assert.equal(verdict.malformed, 0, `telemetry carried ${verdict.malformed} malformed record(s)`);
console.log(`replay-menu-test.mjs: PASS — menu-driven playback ran: replay.crc_compared=` +
  `${verdict.after} after ButtonLoadReplay (0 before the click), ${verdict.records} telemetry ` +
  `records, 0 malformed. Screenshots: ${OUT}-{menu,replaymenu,selected,final}.png`);
