// SPDX-License-Identifier: GPL-3.0-or-later
// Gameplay dataset R1, part 2: replay -> per-interval game state (NDJSON). See docs/DATASET.md.
//
// Plays a saved replay back in THIS build with the engine's -statedump K flag. The engine writes
// one NDJSON line every K logic frames (and one final line when playback ends) to a MEMFS file,
// with full-information state for every player -- not the fog-limited view ControlBridge's
// `observe` gives one player -- plus every command playback fed the simulation since the previous
// line. This script injects the replay before the engine starts (same Module.preRun technique as
// replay-determinism-test.mjs), waits for the engine's own dataset.dump_done, reads the file out
// of MEMFS in chunks, and writes it next to a summary that carries the playback's CRC verdict.
//
// A replay plays back only on a build with the same simulation. The sidecar's source-level identity
// (sim-identity.mjs) is compared with the current build's and a mismatch is refused (FORCE=1
// overrides; playback still stops at the first CRC mismatch, so a wrong guess costs time, not data).
//
// Usage (copy/paste):
//   CAPGPU=1 node web-runtime/dataset/replay-to-states.mjs build/dataset/replays/m0001-0000.rep
//   CAPGPU=1 EVERY=15 node web-runtime/dataset/replay-to-states.mjs <replay.rep> [out.ndjson]
//   CAPGPU=1 FOG_EVERY=150 KEEP_HULKS=1 node web-runtime/dataset/replay-to-states.mjs <replay.rep>
//
// Output: <replay>.states.ndjson and <replay>.extract.json (unless an output path is given).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { withSession } from '../../scripts/cdp-session.mjs';
import {
  ENG, sleep, requireGpu, startServer, waitForServerUp, stopServer, withDeadline, readPageFile,
  buildStamp, buildMismatch, sha256, REPLAY_PATH, STATE_PATH, FAST_CHROME_FLAGS,
} from './lib.mjs';

const NAME = 'replay-to-states.mjs';

const REDUCER = join(ENG, '..', 'dx8wasm', 'web-runtime', 'otel', 'ndjson-to-otel.mjs');

function injector(b64) {
  // Mirrors replay-determinism-test.mjs: wait for the REAL Module (the page replaces the object
  // wholesale, orphaning an early preRun hook), then write the file once user-data.js has mounted
  // /gxuser, holding a run dependency so main() cannot start first.
  return `(() => {
    var B64 = ${JSON.stringify(b64)};
    var tries = 0;
    (function waitForModule() {
      if (window.Module && Array.isArray(window.Module.arguments)) {
        var Module = window.Module;
        Module.preRun = Module.preRun || [];
        Module.preRun.push(function () {
          Module.addRunDependency('gx-dataset-inject');
          (function poll() {
            if (window.gxUserDataState === 'pending') { setTimeout(poll, 50); return; }
            try {
              var FS = Module.FS;
              try { FS.mkdirTree('/gxuser/Replays'); } catch (e) {}
              var bin = atob(B64);
              var bytes = new Uint8Array(bin.length);
              for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              FS.writeFile('${REPLAY_PATH}', bytes);
              console.log('[gxdataset] injected ' + bytes.length + ' bytes');
            } catch (e) { console.log('[gxdataset] injection FAILED: ' + e.message); }
            Module.removeRunDependency('gx-dataset-inject');
          })();
        });
        return;
      }
      if (++tries > 4000) { console.log('[gxdataset] gave up waiting for window.Module'); return; }
      setTimeout(waitForModule, 10);
    })();
  })();`;
}

// Plays `replay` (a Buffer) back with -statedump `every`. Returns the raw NDJSON Buffer plus the
// engine's verdicts. Throws on plumbing failures; CRC verdicts are returned, not thrown, so the
// caller decides (the gate asserts them, a bulk run records them).
export async function extractStates(replay, { every = 30, port = 8231, timeoutMs = 1800000, gpu = !!process.env.CAPGPU, flags = '' } = {}) {
  if (!process.env.GX_CHROME_FLAGS) process.env.GX_CHROME_FLAGS = FAST_CHROME_FLAGS;
  if (!existsSync(REDUCER)) throw new Error(`missing sibling dx8wasm checkout: ${REDUCER}`);
  const { reduce } = await import(REDUCER);
  const t0 = Date.now();
  const srv = startServer(port, { map: null, extra: `-replay 00000000.rep -statedump ${every}${flags ? ' ' + flags : ''}` });
  await waitForServerUp(srv);
  let states = null; let doneLine = null; let logsCopy = [];
  try {
    await withDeadline(withSession('about:blank', async ({ send, sessionId, logs }) => {
      await send('Page.addScriptToEvaluateOnNewDocument', { source: injector(replay.toString('base64')) }, sessionId);
      await send('Page.navigate', { url: srv.url }, sessionId);
      let mismatchAt = 0; let lastReport = Date.now(); let lastFrameSeen = null;
      while (!doneLine) {
        doneLine = logs.find((l) => l.startsWith('[DATASET] dataset.dump_done')) || null;
        const err = logs.find((l) => l.startsWith('[DATASET] dataset.dump_error') || l.startsWith('[gxdataset] injection FAILED'));
        if (err) throw new Error(`engine/page reported: ${err}`);
        // A divergence pauses the game (Recorder.cpp's mismatch handler), so dump_done would never
        // come: stop shortly after the first replay.crc_mismatch and report it instead of timing out.
        if (!mismatchAt && logs.some((l) => l.startsWith('[gxotel] ') && l.includes('"n":"replay.crc_mismatch"'))) mismatchAt = Date.now();
        if (mismatchAt && Date.now() - mismatchAt > 5000) break;
        if (Date.now() - lastReport > 60000) {
          const m = [...logs].reverse().find((l) => l.includes('"n":"logic.frame"'))?.match(/"v":(\d+)/);
          const f = m ? Number(m[1]) : null;
          console.error(`${NAME}: playback at logic frame ${f ?? '?'} after ${Math.round((Date.now() - t0) / 1000)} s`);
          if (f !== null && f === lastFrameSeen) {
            const tail = logs.filter((l) => !l.startsWith('[gxotel] ')).slice(-6)
              .concat(logs.filter((l) => l.startsWith('[gxotel] ')).slice(-4));
            console.error(`${NAME}: frame counter has not moved for 60 s; last page lines:\n  ${tail.join('\n  ')}`);
          }
          lastFrameSeen = f; lastReport = Date.now();
        }
        if (!doneLine) await sleep(1000);
      }
      if (doneLine && / mismatch=1/.test(doneLine)) await sleep(2500);   // let the telemetry detail arrive
      if (doneLine) states = await readPageFile(send, sessionId, STATE_PATH);
      // The telemetry pump flushes once a second; give the last CRC counters time to arrive.
      await sleep(2500);
      logsCopy = logs.slice();
    }, { gpu, windowSize: [800, 600] }), timeoutMs, 'playback');
  } finally {
    await stopServer(srv);
  }
  const injected = logsCopy.find((l) => l.startsWith('[gxdataset] injected'));
  if (!injected || Number(injected.match(/injected (\d+)/)[1]) !== replay.length) {
    throw new Error(`replay injection not confirmed (${injected || 'no line'}) -- the engine did not play this file`);
  }
  if (doneLine && !states) throw new Error(`dump finished (${doneLine}) but ${STATE_PATH} could not be read`);
  const telLines = logsCopy.filter((l) => l.startsWith('[gxotel] ')).map((l) => l.slice(9));
  const seqs = telLines.map((l) => { try { return JSON.parse(l).seq; } catch { return null; } })
    .filter((x) => typeof x === 'number').sort((a, b) => a - b);
  let seqGaps = 0;
  for (let i = 1; i < seqs.length; i++) if (seqs[i] !== seqs[i - 1] + 1) seqGaps++;
  const tel = reduce(telLines);
  const done = doneLine
    ? Object.fromEntries(doneLine.split(' ').slice(2).map((kv) => kv.split('=')).map(([k, v]) => [k, Number(v)]))
    : null;
  return {
    states,
    summary: {
      every,
      wall_ms: Date.now() - t0,
      dump: done,
      // Engine verdict (RecorderClass, via the dump_done console line) and the telemetry one.
      crc_compared: done ? done.compared : 0,
      crc_mismatch_engine: done ? done.mismatch : null,
      crc_compared_telemetry: tel.counters['replay.crc_compared'] ?? 0,
      crc_mismatches: tel.logs.filter((l) => l.name === 'replay.crc_mismatch').map((l) => l.detail)
        .concat(done && done.mismatch ? [`engine: sawCRCMismatch at frame ${done.frame}`] : []),
      tel_seq_gaps: seqGaps,
      tel_dropped: tel.counters['tel.dropped'] ?? 0,
      tel_malformed: tel.malformed,
      states_bytes: states ? states.length : 0,
      states_sha256: states ? sha256(states) : null,
    },
  };
}

async function main() {
  requireGpu(NAME);
  const repPath = process.argv[2];
  if (!repPath) { console.error(`usage: CAPGPU=1 node web-runtime/dataset/${NAME} <replay.rep> [out.ndjson]`); process.exit(2); }
  const every = Number(process.env.EVERY || 30);
  // -fogevery N (shroud grid cadence, default 300; 0 = none) and -keephulks (keep hulks/debris).
  const flags = [process.env.FOG_EVERY !== undefined ? `-fogevery ${Number(process.env.FOG_EVERY)}` : '',
    process.env.KEEP_HULKS ? '-keephulks' : ''].filter(Boolean).join(' ');
  const outPath = process.argv[3] || repPath.replace(/\.rep$/i, '') + '.states.ndjson';
  const sumPath = outPath.replace(/\.states\.ndjson$|\.ndjson$/i, '') + '.extract.json';
  const replay = readFileSync(repPath);
  const sidePath = repPath.replace(/\.rep$/i, '.json');
  if (existsSync(sidePath)) {
    const side = JSON.parse(readFileSync(sidePath, 'utf8'));
    // -aitune applies only while a match is being recorded, so playback would run other AI rates.
    if ((side.slots || []).some((x) => x.ai_tune)) { console.error(`${NAME}: FAIL: this match used AI overrides (-aitune); it cannot be played back`); process.exit(1); }
    const why = buildMismatch(side.build);
    if (why && !process.env.FORCE) {
      console.error(`${NAME}: ${basename(repPath)}: ${why}. A replay only plays back on a build with the same ` +
        `simulation. FORCE=1 to try anyway (playback still stops at the first CRC mismatch).`);
      process.exit(2);
    }
    if (why) console.error(`${NAME}: FORCE=1: playing despite: ${why}`);
  } else {
    console.error(`${NAME}: no sidecar at ${sidePath}; cannot check the build, playing anyway`);
  }
  const { states, summary } = await extractStates(replay, { every, flags, port: Number(process.env.PORT || 8231) });
  if (!states || summary.crc_mismatches.length) {
    console.error(`${NAME}: playback DIVERGED (${summary.crc_mismatches.join('; ')}) -- no state file written`);
    process.exit(1);
  }
  writeFileSync(outPath, states);
  const full = { replay: basename(repPath), replay_sha256: sha256(replay), build: buildStamp(), ...summary };
  writeFileSync(sumPath, JSON.stringify(full, null, 2) + '\n');
  console.log(`${basename(repPath)}: ${summary.dump.records} state records, ${summary.dump.cmds} commands, ` +
    `${summary.crc_compared} CRC comparisons, ${summary.crc_mismatches.length} mismatches, ` +
    `${states.length} bytes -> ${outPath}`);
  if (summary.crc_mismatches.length) process.exit(1);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => { console.error(`${NAME}: FAIL: ${e.message}`); process.exit(1); });
}
