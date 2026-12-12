// SPDX-License-Identifier: GPL-3.0-or-later
// The machine oracle that replaces "boot a skirmish and *listen*".
//
// Why this exists: the asset shrink (docs/ASSET-SIZE.md) hinges on one question — can a file
// still NAMED .wav, but holding MP3 bytes, be decoded and played by the shipped engine? If yes,
// ~590 MB comes off the bundle by re-encoding alone, with no loader changes and no renaming of
// the .ini/.w3d asset references. The experiment was previously blocked because its stated gate
// was a human at a speaker, which no headless harness can be.
//
// The oracle: web/game-html.mjs instruments the Web Audio path and publishes window.__gxAudio
// with { ctxs, buffers, played, nonSilent, maxRms }. This drives the shell to make a sound and
// then asserts on those numbers.
//
// What each number can and cannot prove — this is the whole design:
//   ctxs/buffers/played  the engine allocated buffers and started sources. A FAILED decode that
//                        falls back to silence does all of this too, so these cannot answer the
//                        question. They are reported to distinguish "audio path never ran"
//                        (all zero — a broken test) from "audio path ran and was silent" (a real
//                        negative result).
//   maxRms/nonSilent     the actual sample values. Only these separate "played audio" from
//                        "played nothing", so the pass/fail assertion is on maxRms.
//
// Usage:
//   GX_BUILD_DIR=build/wasm-engine-release PORT=8153 node scripts/serve-game.mjs &
//   CAPGPU=1 node web-runtime/audio-decode-test.mjs http://127.0.0.1:8153/
//
// Exit 0 = non-silent audio reached the mixer. Exit 1 = it did not, with the counters showing
// how far the path got.
import assert from 'node:assert/strict';
import { clickAt, moveTo } from '../scripts/cdp-input.mjs';
import { withSession } from '../scripts/cdp-session.mjs';

const url = process.argv[2] || 'http://127.0.0.1:8153/';
const bootMs = Number(process.argv[3] || 120000);

// Main-menu coordinates at --window-size=1280,800, shared with options-roundtrip-test.mjs.
// Any main-menu push button plays the UI click sound, which is what we need; OPTIONS is used
// because its coordinate is already verified by that test.
const MENU_BUTTON = { x: 1029, y: 301 };
// Bottom-left backdrop, away from the menu panel and from the #mpbar DOM overlay. Same point
// options-roundtrip-test.mjs primes from.
const PRIME_POINT = { x: 8, y: 704 };

// -80 dBFS. Below any real game sound and far above float denormal noise, so this cannot pass
// on a buffer that was allocated and left zeroed.
const SILENCE_FLOOR = 1e-3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// SwiftShader runs the shell at a few FPS, which changes input timing and has hidden real bugs
// before. Allow the override explicitly rather than silently degrading — but unlike the render
// gates, audio does not depend on the GPU, so this is a warning rather than a refusal.
const gpu = !!process.env.CAPGPU;
if (!gpu) {
  console.warn('audio-decode-test: running without CAPGPU=1 — audio does not need the GPU, but ' +
    'the shell renders at a few FPS under SwiftShader, so input timing is slower.');
}

const code = await withSession(url, async ({ send, sessionId, logs, screenshot }) => {
  const evaluate = async (expression) => {
    const { result } = await send('Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true }, sessionId);
    return result?.value;
  };

  // 1. Wait for the engine to create its AudioContext. That happens during boot, well before
  //    anything is played, so it is the earliest signal that the audio subsystem came up at all.
  const deadline = Date.now() + bootMs;
  let stats = null;
  while (Date.now() < deadline) {
    stats = await evaluate('window.__gxAudio ? JSON.parse(JSON.stringify(window.__gxAudio)) : null');
    if (stats && stats.ctxs > 0) break;
    await sleep(1000);
  }
  if (!stats) {
    console.error('FAIL: window.__gxAudio never appeared — the page did not load, or this build ' +
      'predates the audio instrumentation in web/game-html.mjs.');
    return 1;
  }
  if (!stats.ctxs) {
    console.error(`FAIL: no AudioContext was created within ${bootMs} ms. The engine's audio ` +
      'subsystem did not initialise, which is a different failure from "audio decoded silently".');
    console.error('  last stats:', JSON.stringify(stats));
    return 1;
  }
  console.log(`audio subsystem up: ${stats.ctxs} AudioContext(s) after boot`);

  // 2. Wake the shell. The main menu boots HIDDEN and reveals only after ~20 px of pointer
  //    MOVEMENT — a teleporting synthetic pointer never wakes it, so the first click would land
  //    on a hidden button. See docs/INPUT-WALL-wasm.md.
  await moveTo(send, sessionId, PRIME_POINT.x, PRIME_POINT.y);
  for (let i = 0; i < 12; i++) {
    await send('Input.dispatchMouseEvent',
      { type: 'mouseMoved', x: PRIME_POINT.x + i * 3, y: PRIME_POINT.y - i * 3 }, sessionId);
    await sleep(30);
  }
  await sleep(1500);

  // 3. Click a menu button. The click both plays the UI sound and (on a normal autoplay policy)
  //    would satisfy the gesture requirement — the harness already launches Chrome with
  //    --autoplay-policy=no-user-gesture-required, so a suspended context is not a confound here.
  const before = await evaluate('JSON.parse(JSON.stringify(window.__gxAudio))');
  await clickAt(send, sessionId, MENU_BUTTON.x, MENU_BUTTON.y);

  // 4. Poll for non-silent audio. Sounds are short, but the engine may take a beat to load and
  //    submit the buffer, so poll rather than sampling once.
  const audioDeadline = Date.now() + 20000;
  let after = before;
  while (Date.now() < audioDeadline) {
    after = await evaluate('JSON.parse(JSON.stringify(window.__gxAudio))');
    if (after.maxRms > SILENCE_FLOOR) break;
    await sleep(500);
  }

  console.log('audio stats before click:', JSON.stringify(before));
  console.log('audio stats after  click:', JSON.stringify(after));

  const engineLogs = logs.filter((l) => /audio|sound|wav|mp3|openal/i.test(l)).slice(-15);
  if (engineLogs.length) {
    console.log('--- audio-related console lines ---');
    for (const l of engineLogs) console.log('  ' + l);
  }

  if (after.maxRms > SILENCE_FLOOR) {
    console.log(`PASS: non-silent audio reached the mixer (maxRms=${after.maxRms.toFixed(5)}, ` +
      `${after.nonSilent} non-silent of ${after.played} started sources).`);
    return 0;
  }

  // Distinguish the negative outcomes, because they mean completely different things.
  // `played === 0` has TWO causes and the console is what separates them: either the decode
  // failed so there was never a buffer to start (a real negative result — verified against
  // deliberately corrupted archives, which produce exactly this plus decoder errors below), or
  // nothing ever tried to make a sound (a harness problem). Do not collapse them: an earlier
  // version of this file reported the harness explanation unconditionally and would have
  // mislabelled a genuine decode failure as a broken test.
  const decoderErrors = logs.filter((l) => /Failed to find|Invalid data|could not find codec|decode/i.test(l));
  if (after.played === 0 && decoderErrors.length) {
    console.error(`FAIL: no buffer source was ever started, and the decoder logged ` +
      `${decoderErrors.length} error(s) — the audio data could not be decoded at all. This is a ` +
      'real negative result about the ASSET DATA, not a harness fault.');
    console.error('  first decoder error: ' + decoderErrors[0]);
  } else if (after.played === 0) {
    console.error('FAIL (inconclusive): no buffer source was ever started AND the decoder logged ' +
      'nothing, so nothing even attempted to make a sound. That points at the harness rather ' +
      'than the data — the click probably did not reach a gadget. Re-check MENU_BUTTON against a ' +
      'fresh capture before concluding anything about decoding.');
  } else {
    console.error(`FAIL: ${after.played} buffer source(s) started but every one was silent ` +
      `(maxRms=${after.maxRms}). The audio path ran and produced no samples — for the ` +
      'MP3-named-.wav experiment this is the real negative result: the decode did not happen.');
  }
  try {
    const { writeFileSync } = await import('node:fs');
    writeFileSync('/tmp/audio-decode-fail.png', await screenshot());
    console.error('  wrote /tmp/audio-decode-fail.png');
  } catch { /* screenshot is a nicety, not the oracle */ }
  return 1;
}, { gpu });

process.exit(code);
